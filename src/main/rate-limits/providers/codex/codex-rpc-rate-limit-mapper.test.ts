import { describe, expect, it } from 'vitest'
import { mapCodexRpcRateLimits } from './codex-rpc-rate-limit-mapper'

describe('mapCodexRpcRateLimits window lengths', () => {
  it('keeps the 30-day window that Free and Go plans report', () => {
    const limits = mapCodexRpcRateLimits({
      rateLimits: { planType: 'free', primary: { usedPercent: 12, windowDurationMins: 43_200 } }
    })
    expect(limits.session?.windowMinutes).toBe(43_200)
    expect(limits.weekly).toBeNull()
  })

  it('snaps one-minute drift to the 5h and weekly windows', () => {
    const limits = mapCodexRpcRateLimits({
      rateLimits: {
        primary: { usedPercent: 1, windowDurationMins: 299 },
        secondary: { usedPercent: 2, windowDurationMins: 10_081 }
      }
    })
    expect(limits.session?.windowMinutes).toBe(300)
    expect(limits.weekly?.windowMinutes).toBe(10_080)
  })
})
