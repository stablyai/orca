import { describe, expect, it } from 'vitest'
import { mapCursorUsageSummary, parseCursorUsageSummary } from './cursor-usage-mapping'

describe('mapCursorUsageSummary', () => {
  it('sets isTeamOverall when a disabled plan pool falls back to overall', () => {
    const mapped = mapCursorUsageSummary(
      parseCursorUsageSummary({
        billingCycleStart: '2026-12-01T00:00:00.000Z',
        billingCycleEnd: '2027-01-01T00:00:00.000Z',
        membershipType: 'enterprise',
        limitType: 'team',
        individualUsage: {
          plan: { enabled: false, used: 0, limit: 0, totalPercentUsed: 0 },
          overall: { enabled: true, used: 1200, limit: 5000, totalPercentUsed: 24 }
        }
      })
    )

    expect(mapped.monthly?.usedPercent).toBe(24)
    expect(mapped.isTeamOverall).toBe(true)
  })

  it('sets isTeamOverall when a team summary reports overall without a plan pool', () => {
    const mapped = mapCursorUsageSummary(
      parseCursorUsageSummary({
        membershipType: 'enterprise',
        limitType: 'team',
        individualUsage: {
          plan: null,
          overall: { enabled: true, totalPercentUsed: 42 }
        }
      })
    )

    expect(mapped.monthly?.usedPercent).toBe(42)
    expect(mapped.isTeamOverall).toBe(true)
  })

  it('keeps isTeamOverall false when an enabled plan pool is metered', () => {
    const mapped = mapCursorUsageSummary(
      parseCursorUsageSummary({
        membershipType: 'enterprise',
        limitType: 'team',
        individualUsage: {
          plan: { enabled: true, totalPercentUsed: 15 },
          overall: { enabled: true, totalPercentUsed: 42 }
        }
      })
    )

    expect(mapped.monthly?.usedPercent).toBe(15)
    expect(mapped.isTeamOverall).toBe(false)
  })

  it('keeps isTeamOverall false when limitType is not team', () => {
    const mapped = mapCursorUsageSummary(
      parseCursorUsageSummary({
        membershipType: 'pro',
        limitType: 'user',
        individualUsage: {
          plan: { enabled: false, totalPercentUsed: 0 },
          overall: { enabled: true, totalPercentUsed: 24 }
        }
      })
    )

    expect(mapped.monthly?.usedPercent).toBe(24)
    expect(mapped.isTeamOverall).toBe(false)
  })

  it('keeps isTeamOverall false when both plan and overall pools are disabled', () => {
    const mapped = mapCursorUsageSummary(
      parseCursorUsageSummary({
        membershipType: 'enterprise',
        limitType: 'team',
        individualUsage: {
          plan: { enabled: false, totalPercentUsed: 0 },
          overall: { enabled: false, totalPercentUsed: 24 }
        }
      })
    )

    expect(mapped.monthly).toBeNull()
    expect(mapped.isTeamOverall).toBe(false)
  })
})
