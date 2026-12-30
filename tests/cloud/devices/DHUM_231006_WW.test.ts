import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import DUT from '@/cloud/devices/DHUM_231006_WW'
import type { Metadata } from '@/cloud/thinq'
import * as TLV from '@/util/tlv'
import { MockHAConnection, MockThinq2Device, buf } from '@/tests/helpers/mocks'

const DEVICE_ID = 'test-id'
const MODEL_ID = 'DHUM_231006_WW'
const META: Metadata = { modelId: MODEL_ID, modelName: 'TEST DHUM', swVersion: '311' }

// Captured from DHUM_231006_WW cf69d18f on 2026-07-27.
const VALUES_RESPONSE_HEX =
    '000004000000A7020470707DC17E50567E8894D02D7F503686C087008980C900D80187806150B4CD90308840CE80AB00A88187C1E801EE40618089408380EA406241F8008C901B8CD024B5D056B600B648B5D013B600B642B5D055B600B647B5D014B600B648B5D016B600B6485CF05614135D301500FFFA80CDC05DC3'
const HIGH_RESPONSE_HEX = '000004000000A702047D177E86B5D056B600B646B5D014B600B646B5D016B600B64648F8'

const MODES = [
    ['Smart Plus', 86],
    ['Silent', 19],
    ['Intensive', 20],
    ['Quick', 85],
    ['Custom', 22],
] as const

const FANS = [
    ['auto', 8],
    ['low', 2],
    ['medium', 4],
    ['high', 6],
    ['turbo', 7],
] as const

function makeDevice() {
    const ha = new MockHAConnection()
    const thinq = new MockThinq2Device(DEVICE_ID, META)
    const dev = new DUT(ha.asConnection(), thinq, META)
    thinq.resetRecorder()
    return { ha, thinq, dev }
}

function writtenFields(thinq: MockThinq2Device) {
    const packet = thinq.outbox[thinq.outbox.length - 1]
    assert.ok(packet)
    return TLV.parse(packet.subarray(11, packet.length - 2)).map(({ t, v }) => ({ t, v }))
}

describe(MODEL_ID, () => {
    test('discovery exposes only confirmed entities and derives model enum options', () => {
        const { ha, dev } = makeDevice()
        const components = ha.devices[DEVICE_ID]!.config!.components as Record<string, Record<string, unknown>>

        assert.deepEqual(
            components.humidifier.modes,
            MODES.map(([label]) => label),
        )
        assert.deepEqual(
            components.fan_speed.options,
            FANS.map(([label]) => label),
        )
        assert.ok(!components.ionizer)
        assert.ok(components.uv_nano)
        assert.ok(components.bucket_light)
        assert.ok(components.off_timer)
        assert.equal(components.off_timer.max, 8)
        assert.ok(components.bucket_full)
        assert.ok(components.temperature)
        assert.ok(components.child_lock)
        assert.ok(components.display)
        assert.ok(components.bell)
        assert.ok(components.light_brightness)
        assert.ok(components.auto_dry)
        assert.ok(components.auto_dry_remaining)
        assert.deepEqual(components.swing.options, ['Space', 'Multi', 'Focus', 'Up-down'])
        assert.deepEqual(components.light_color.options, [
            'White',
            'Marine Blue',
            'Long Green',
            'Salmon Pink',
            'Lavender',
            'Sky',
            'Sunlight',
            'Magenta Pink',
        ])
        dev.drop()
    })

    test('real initial response completes startup and decodes the confirmed 231006 state', () => {
        const { ha, thinq, dev } = makeDevice()
        thinq.emit('data', buf(VALUES_RESPONSE_HEX))
        const properties = ha.devices[DEVICE_ID]!.properties

        assert.equal(dev.query_caps_timeout, undefined)
        assert.equal(dev.query_values_timeout, undefined)
        assert.equal(properties['humidifier-power'], 'ON')
        assert.equal(properties['humidifier-mode'], 'Smart Plus')
        assert.equal(properties['fan_speed-'], 'auto')
        assert.equal(properties['humidifier-target_humidity'], 45)
        assert.equal(properties['humidifier-current_humidity'], 48)
        assert.equal(properties['ionizer-'], undefined)
        assert.equal(properties['uv_nano-'], 'ON')
        assert.equal(properties['bucket_light-'], 'OFF')
        assert.equal(properties['bucket_full-'], 'OFF') // 0x186=0 seeds the sensor
        assert.equal(properties['off_timer-'], 0)
        assert.equal(properties['auto_dry-'], 'Off') // 0x20e=0 in this capture
        assert.equal(properties['auto_dry_remaining-'], 0)
        dev.drop()
    })

    test('auto dry sensors decode the live-mapped enum and remaining minutes', () => {
        const { ha, dev } = makeDevice()

        // Live capture: the KR app's 10/30/60 min options report 2/3/4.
        dev.processKeyValue(0x20e, 2)
        assert.equal(ha.devices[DEVICE_ID]!.properties['auto_dry-'], '10 min')
        dev.processKeyValue(0x20e, 3)
        assert.equal(ha.devices[DEVICE_ID]!.properties['auto_dry-'], '30 min')
        dev.processKeyValue(0x20e, 4)
        assert.equal(ha.devices[DEVICE_ID]!.properties['auto_dry-'], '60 min')
        dev.processKeyValue(0x20e, 253) // 스마트건조
        assert.equal(ha.devices[DEVICE_ID]!.properties['auto_dry-'], 'Smart')
        dev.processKeyValue(0x225, 10) // drying countdown starts after power-off
        assert.equal(ha.devices[DEVICE_ID]!.properties['auto_dry_remaining-'], 10)
        dev.processKeyValue(0x20e, 0)
        assert.equal(ha.devices[DEVICE_ID]!.properties['auto_dry-'], 'Off')
        dev.drop()
    })

    test('real fan response decodes high and ignores repeated capability rows as state', () => {
        const { ha, thinq, dev } = makeDevice()
        thinq.emit('data', buf(VALUES_RESPONSE_HEX))
        thinq.emit('data', buf(HIGH_RESPONSE_HEX))

        assert.equal(ha.devices[DEVICE_ID]!.properties['fan_speed-'], 'high')
        assert.equal(dev.raw_clip_state[0x2d7], undefined)
        assert.equal(dev.raw_clip_state[0x2d8], undefined)
        assert.equal(dev.raw_clip_state[0x2d9], undefined)
        dev.drop()
    })

    test('fan writes use the bare 0x1fa shape from captured cloud writes', () => {
        const { thinq, dev } = makeDevice()

        dev.setProperty('fan_speed-', 'high')
        assert.deepEqual(writtenFields(thinq), [{ t: 0x1fa, v: 6 }])
        thinq.resetRecorder()
        dev.setProperty('fan_speed-', 'auto')
        assert.deepEqual(writtenFields(thinq), [{ t: 0x1fa, v: 8 }])
        dev.drop()
    })

    test('derived inverse tables encode every advertised mode and fan', () => {
        const { thinq, dev } = makeDevice()

        for (const [label, wire] of MODES) {
            thinq.resetRecorder()
            dev.setProperty('humidifier-mode', label)
            assert.deepEqual(writtenFields(thinq), [
                { t: 0x1f9, v: wire },
                { t: 0x1f7, v: 1 },
            ])
        }
        for (const [label, wire] of FANS) {
            thinq.resetRecorder()
            dev.setProperty('fan_speed-', label)
            assert.deepEqual(writtenFields(thinq), [{ t: 0x1fa, v: wire }])
        }
        dev.drop()
    })

    test('unknown enum values publish HA unknown and unknown commands are rejected', () => {
        const { ha, thinq, dev } = makeDevice()

        dev.processKeyValue(0x1f9, 999)
        dev.processKeyValue(0x1fa, 999)
        assert.equal(ha.devices[DEVICE_ID]!.properties['humidifier-mode'], 'unknown')
        assert.equal(ha.devices[DEVICE_ID]!.properties['fan_speed-'], 'unknown')

        thinq.resetRecorder()
        dev.setProperty('humidifier-mode', 'not-a-mode')
        dev.setProperty('fan_speed-', 'not-a-fan')
        assert.equal(thinq.outbox.length, 0)
        dev.drop()
    })

    test('KR extension fields decode as captured from the live unit', () => {
        const { ha, dev } = makeDevice()
        const properties = ha.devices[DEVICE_ID]!.properties

        dev.processKeyValue(0x1fd, 49) // 24.5°C
        dev.processKeyValue(0x189, 2) // Focus
        dev.processKeyValue(0x3a9, 1) // child lock on
        dev.processKeyValue(0x21f, 1) // display off (inverted)
        dev.processKeyValue(0x3a0, 1) // button sound off (inverted)
        dev.processKeyValue(0x185, 120) // app's lowest step = 20%
        dev.processKeyValue(0x3e0, 4) // Lavender
        dev.processKeyValue(0x186, 1) // waterTank.full: 1 = full (stop)

        assert.equal(properties['temperature-'], 24.5)
        assert.equal(properties['swing-'], 'Focus')
        assert.equal(properties['child_lock-'], 'ON')
        assert.equal(properties['display-'], 'OFF')
        assert.equal(properties['bell-'], 'OFF')
        assert.equal(properties['light_brightness-'], 20)
        assert.equal(properties['light_color-'], 'Lavender')
        assert.equal(properties['bucket_full-'], 'ON')
        dev.drop()
    })

    test('KR extension writes encode the captured wire shapes', () => {
        const { thinq, dev } = makeDevice()
        thinq.emit('data', buf(VALUES_RESPONSE_HEX))
        thinq.resetRecorder()

        dev.setProperty('humidifier-mode', 'Custom')
        assert.deepEqual(writtenFields(thinq), [
            { t: 0x1f9, v: 22 },
            { t: 0x1f7, v: 1 },
        ])

        dev.setProperty('light_brightness-', '60')
        assert.deepEqual(writtenFields(thinq), [{ t: 0x185, v: 160 }])

        dev.setProperty('display-', 'ON')
        assert.deepEqual(writtenFields(thinq), [{ t: 0x21f, v: 0 }])

        dev.setProperty('swing-', 'Focus')
        assert.deepEqual(writtenFields(thinq)[0], { t: 0x189, v: 2 })
        dev.drop()
    })

    test('bucket notifications publish one final state, 0x2b1 never publishes (GEN-130)', () => {
        const { ha, dev } = makeDevice()
        const publishes: Array<[string, string | number]> = []
        const orig = ha.publishProperty.bind(ha)
        ha.publishProperty = (id: string, property: string, value: string | number | undefined) => {
            publishes.push([property, value ?? 'None'])
            orig(id, property, value)
        }
        const properties = ha.devices[DEVICE_ID]!.properties

        // Full notify captured 2026-12-29T10:40:34.481Z from the live KR unit:
        // 0x336=42, 0x186=1, 0x2b1=256, 0x2b2=1. The old code published
        // ON→OFF→ON here (0x2b1=256 was misread as "emptied"), leaving a
        // 0-second OK sandwich in the HA history.
        dev.processKeyValue(0x336, 42)
        dev.processKeyValue(0x186, 1)
        dev.processKeyValue(0x2b1, 256)
        dev.processKeyValue(0x2b2, 1)
        assert.equal(properties['bucket_full-'], 'ON')
        assert.deepEqual(
            publishes.filter(([p]) => p === 'bucket_full-'),
            [['bucket_full-', 'ON']],
        )

        // Emptied notify captured 2026-12-29T11:04:43.919Z: 0x186=0, 0x2b1=256,
        // 0x2b2=0 — one clean OFF.
        dev.processKeyValue(0x186, 0)
        dev.processKeyValue(0x2b1, 256)
        dev.processKeyValue(0x2b2, 0)
        assert.equal(properties['bucket_full-'], 'OFF')
        assert.deepEqual(
            publishes.filter(([p]) => p === 'bucket_full-'),
            [
                ['bucket_full-', 'ON'],
                ['bucket_full-', 'OFF'],
            ],
        )
        dev.drop()
    })
})
