import { describe, expect, it } from 'vitest'
import { formatUiNarrowDurationFromSeconds, formatUiRelativeTime } from './relative-time-format'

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
  const DAY = 86_400_000

  it.each([
    [20 * DAY, '20 days ago'],
    [29 * DAY, '29 days ago'],
    [60 * DAY, '2 months ago'],
    [90 * DAY, '3 months ago'],
    [400 * DAY, 'last year'],
    [750 * DAY, '2 years ago'],
    [-60 * DAY, 'in 2 months']
  ])('rolls %i ms past days into months and years', (diffMs, expected) => {
    expect(formatUiRelativeTime(-diffMs, 'en')).toBe(expected)
  })

  it.each([
    [5 * 60_000, '5 minutes ago'],
    [3 * 3_600_000, '3 hours ago']
  ])('keeps %i ms at minutes and hours', (diffMs, expected) => {
    expect(formatUiRelativeTime(-diffMs, 'en')).toBe(expected)
  })
})
