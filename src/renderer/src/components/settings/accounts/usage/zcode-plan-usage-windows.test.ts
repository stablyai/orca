import { describe, expect, it } from 'vitest'
import type { RateLimitWindow } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatWindowReset } from './zcode-plan-usage-windows'

const NOW = 1_765_000_000_000

function window(resetsAt: number | null): RateLimitWindow {
  return { usedPercent: 40, windowMinutes: 10080, resetsAt, resetDescription: null }
}

describe('formatWindowReset', () => {
  it('counts down to a future reset', () => {
    expect(formatWindowReset(window(NOW + 90 * 60_000), NOW)).toBe('1h 30m')
  })

  it.each([null, 0, NOW - 1])('omits a missing, zero or passed reset (%s)', (resetsAt) => {
    expect(formatWindowReset(window(resetsAt), NOW)).toBeNull()
  })

  it.each([Number.NaN, Infinity, 8.64e15 + 1])('omits the unrepresentable reset %s', (resetsAt) => {
    expect(formatWindowReset(window(resetsAt), NOW)).toBeNull()
  })
})
