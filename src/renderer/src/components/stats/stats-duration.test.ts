import { describe, expect, it } from 'vitest'
import { formatStatsWorkedDuration } from './stats-duration'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000

describe('formatStatsWorkedDuration', () => {
  it('keeps the English narrow units', () => {
    expect(formatStatsWorkedDuration(0, 'en')).toBe('0m')
    expect(formatStatsWorkedDuration(6 * MINUTE_MS, 'en')).toBe('6m')
    expect(formatStatsWorkedDuration(2 * HOUR_MS + 5 * MINUTE_MS, 'en')).toBe('2h 5m')
    expect(formatStatsWorkedDuration(3 * DAY_MS + 14 * HOUR_MS, 'en')).toBe('3d 14h')
    expect(formatStatsWorkedDuration(3 * DAY_MS, 'en')).toBe('3d 0h')
  })

  it('uses the UI locale narrow units', () => {
    expect(formatStatsWorkedDuration(3 * DAY_MS + 14 * HOUR_MS, 'ko')).toBe('3일 14시간')
    expect(formatStatsWorkedDuration(6 * MINUTE_MS, 'ko')).toBe('6분')
  })
})
