import { describe, expect, it } from 'vitest'
import { formatRateLimitWindowChipLabel } from './rate-limit-window-localized-label'

const NOW = 1_765_000_000_000
const HOUR = 60 * 60 * 1000

describe('formatRateLimitWindowChipLabel', () => {
  it('counts down to a known reset and reads a passed one, including epoch 0, as now', () => {
    expect(
      formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt: NOW + 26 * HOUR }, NOW)
    ).toBe('1d 2h')
    expect(formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt: 0 }, NOW)).toBe('now')
  })

  it.each([null, Number.NaN, Infinity, -Infinity, 8.64e15 + 1])(
    'falls back to the window length for reset %s',
    (resetsAt) => {
      expect(formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt }, NOW)).toBe('5h')
    }
  )
})
