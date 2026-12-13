import { describe, expect, it } from 'vitest'
import { formatUiNarrowDurationFromSeconds } from './relative-time-format'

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
