import DhumDevice, { defineDhumProfile } from './dhum_common'
import type * as TLV from '@/util/tlv'

/**
 * LG Dehumidifier DHUM_231006_WW (deviceType 403, BEKEN_BK7234, protocolVer 7).
 *
 * A captured values packet reports modes 19/20/85/86 and fan-memory rows using
 * 2/7/8. Captured cloud writes additionally confirm fan 6. LG's model metadata
 * defines code 4 as the remaining medium fan level.
 *
 * The KR-market unit was additionally verified field-by-field against live
 * traffic: mode 22 (the app's "맞춤"/Custom mode), air direction on 0x189,
 * temperature on 0x1fd (°C×2), child lock on 0x3a9, screen on 0x21f and button
 * sound on 0x3a0 (both inverted: 0=on), bucket light brightness on 0x185
 * (% = wire − 100) and color on 0x3e0. Bucket-full reads waterTank.full on
 * 0x186 (0=not full, non-zero=full), and the app's timer UI caps the off
 * timer at 8 hours. No ionizer — the KR model.json has no such field.
 */
export default class Device extends DhumDevice {
    static profile = defineDhumProfile({
        modes: [
            [86, 'Smart Plus'],
            [19, 'Silent'],
            [20, 'Intensive'],
            [85, 'Quick'],
            [22, 'Custom'],
        ],
        fans: [
            [8, 'auto'],
            [2, 'low'],
            [4, 'medium'],
            [6, 'high'],
            [7, 'turbo'],
        ],
        lowFanClip: 2,
        combinedInitialResponse: true,
        features: {
            // No ionizer/plasma field anywhere in the KR model.json — the unit
            // physically has none; ON/OFF writes were silently ignored.
            ionizer: false,
            uvNano: true,
            bucketLight: true,
            bucketFull: true,
            offTimer: true,
            offTimerMaxHours: 8,
            temperature: true,
            childLock: true,
            display: true,
            bell: true,
            lightBrightness: true,
            autoDry: [
                // model.json airState.miscFuncState.autoDry (0x20e), labels
                // corrected against live app traffic: Off → 0, 10 min → 2,
                // 30 min → 3, 60 min → 4, 253 → the official 'Smart Dry'
                // (lang pack @AP_DHUM_SMART_DRY, en). The model enum also
                // defines value 1 (STEP1), but no app we can observe offers
                // it, its @STEP1 key resolves in no language pack, and its
                // meaning is unverifiable, so it stays out of the select:
                // [1, 'Step 1'],
                [0, 'Off'],
                [2, '10 min'],
                [3, '30 min'],
                [4, '60 min'],
                [253, 'Smart Dry'],
            ],
            swing: [
                [0, 'Space'],
                [1, 'Multi'],
                [2, 'Focus'],
                [3, 'Up-down'],
            ],
            lightColor: [
                // App list order == enum order (model mood enum starts at
                // COLOR_TYPE_1 for value 0); confirmed live: v=7 renders
                // magenta pink, which the app lists last.
                [0, 'White'],
                [1, 'Marine Blue'],
                [2, 'Long Green'],
                [3, 'Salmon Pink'],
                [4, 'Lavender'],
                [5, 'Sky'],
                [6, 'Sunlight'],
                [7, 'Magenta Pink'],
            ],
        },
    })

    isCapsResponse(tlvArray: TLV.TLV[]) {
        /*
         * Unlike 056905, this model's captured initial response has no 0x2da
         * marker. It combines current values with the repeated 0x2d7/0x2d8/
         * 0x2d9 mode/fan capability rows, so recognize that observed shape.
         */
        const tags = new Set(tlvArray.map(({ t }) => t))
        return (
            (tags.has(0x1f7) &&
                tags.has(0x1f9) &&
                tags.has(0x1fa) &&
                tags.has(0x2d7) &&
                tags.has(0x2d8) &&
                tags.has(0x2d9)) ||
            super.isCapsResponse(tlvArray)
        )
    }
}
