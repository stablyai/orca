import { describe, expect, it } from 'vitest'
import { formatUiNarrowDurationFromSeconds, formatUiRelativeTime } from './relative-time-format'

const DAY_MS = 86_400_000

describe('formatUiNarrowDurationFromSeconds', () => {
  it.each([
    [30, '30s'],
    [120, '2m'],
    [3599, '1h'],
    [3600, '1h'],
    [5400, '2h'],
    [84600, '1d']
  ])('formats %i seconds as %s', (seconds, expected) => {
    expect(formatUiNarrowDurationFromSeconds(seconds, 'en')).toBe(expected)
  })
})

describe('formatUiRelativeTime', () => {
  it.each([
    [-29 * DAY_MS, '29 days ago'],
    [-29.6 * DAY_MS, 'last month'],
    [-95 * DAY_MS, '3 months ago'],
    [-3 * 365 * DAY_MS, '3 years ago'],
    [95 * DAY_MS, 'in 3 months']
  ])('rolls %i ms up to %s', (diffMs, expected) => {
    expect(formatUiRelativeTime(diffMs, 'en')).toBe(expected)
  })
})
