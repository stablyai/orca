import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import {
  AccountSoftUsageCapSchema,
  SoftUsageCapsSchema,
  normalizeSoftUsageCaps,
  readAccountSoftUsageCap,
  withAccountSoftUsageCap
} from '../settings/soft-usage-caps'
import { evaluatePayerDemand, hasCrossedSoftUsageCap } from './next-account-in-order'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const STALE_MS = 10 * 60_000

function reading(
  provider: 'codex' | 'claude',
  windows: {
    session?: { usedPercent: number; resetsAt?: number | null } | null
    weekly?: { usedPercent: number; resetsAt?: number | null } | null
  },
  extra?: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider,
    updatedAt: NOW - 1_000,
    status: 'ok',
    error: null,
    session: windows.session
      ? {
          usedPercent: windows.session.usedPercent,
          windowMinutes: 300,
          resetsAt:
            windows.session.resetsAt === undefined ? NOW + 2 * HOUR : windows.session.resetsAt,
          resetDescription: null
        }
      : null,
    weekly: windows.weekly
      ? {
          usedPercent: windows.weekly.usedPercent,
          windowMinutes: 10_080,
          resetsAt:
            windows.weekly.resetsAt === undefined ? NOW + 24 * HOUR : windows.weekly.resetsAt,
          resetDescription: null
        }
      : null,
    ...extra
  }
}

describe('evaluatePayerDemand soft usage caps', () => {
  const demand = { provider: 'codex' as const, scope: 'all' as const }

  it('keeps exact 100% threshold unchanged when no soft cap is configured', () => {
    const at99 = evaluatePayerDemand(
      demand,
      reading('codex', { session: { usedPercent: 99 } }),
      NOW,
      {
        staleMs: STALE_MS
      }
    )
    expect(at99.status).toBe('room')
    expect(at99.softCapped).toBeUndefined()

    const at100 = evaluatePayerDemand(
      demand,
      reading('codex', { session: { usedPercent: 100 } }),
      NOW,
      { staleMs: STALE_MS }
    )
    expect(at100.status).toBe('spent')
    expect(at100.softCapped).toBeUndefined()
  })

  it('skips an account at sessionPercent 30 and allows it at 29', () => {
    const softCap = { sessionPercent: 30 }

    const at29 = evaluatePayerDemand(
      demand,
      reading('codex', { session: { usedPercent: 29 } }),
      NOW,
      {
        staleMs: STALE_MS,
        softCap
      }
    )
    expect(at29.status).toBe('room')
    expect(at29.softCapped).toBeUndefined()

    const at30 = evaluatePayerDemand(
      demand,
      reading('codex', { session: { usedPercent: 30 } }),
      NOW,
      {
        staleMs: STALE_MS,
        softCap
      }
    )
    expect(at30.status).toBe('spent')
    expect(at30.softCapped).toBe(true)
    expect(at30.freesAt).toBe(NOW + 2 * HOUR)
  })

  it('skips an account at weeklyPercent 50 even when 5h session usage is 10%', () => {
    const softCap = { weeklyPercent: 50 }

    const at49 = evaluatePayerDemand(
      demand,
      reading('codex', { session: { usedPercent: 10 }, weekly: { usedPercent: 49 } }),
      NOW,
      { staleMs: STALE_MS, softCap }
    )
    expect(at49.status).toBe('room')

    const at50 = evaluatePayerDemand(
      demand,
      reading('codex', { session: { usedPercent: 10 }, weekly: { usedPercent: 50 } }),
      NOW,
      { staleMs: STALE_MS, softCap }
    )
    expect(at50.status).toBe('spent')
    expect(at50.softCapped).toBe(true)
    expect(at50.freesAt).toBe(NOW + 24 * HOUR)
  })

  it('does not let overage bypass an explicit soft cap and clears once the window resets', () => {
    const softCap = { sessionPercent: 25 }
    const withOverage = reading(
      'claude',
      { session: { usedPercent: 25 } },
      {
        extraUsage: {
          enabled: true,
          disabledReason: null,
          resetsAt: null,
          unit: 'credits',
          balance: 100,
          unlimited: false
        }
      }
    )
    const capped = evaluatePayerDemand(
      { provider: 'claude', scope: 'ordinary' },
      withOverage,
      NOW,
      {
        staleMs: STALE_MS,
        allowOverage: true,
        softCap
      }
    )
    expect(capped.status).toBe('spent')
    expect(capped.softCapped).toBe(true)

    const elapsed = reading('codex', {
      session: { usedPercent: 35, resetsAt: NOW - 1_000 },
      weekly: { usedPercent: 12, resetsAt: NOW + 24 * HOUR }
    })
    expect(evaluatePayerDemand(demand, elapsed, NOW, { staleMs: STALE_MS, softCap }).status).toBe(
      'room'
    )
    expect(hasCrossedSoftUsageCap(elapsed, softCap, NOW, { staleMs: STALE_MS })).toBe(false)
    expect(
      hasCrossedSoftUsageCap(reading('codex', { session: { usedPercent: 25 } }), softCap, NOW, {
        staleMs: STALE_MS
      })
    ).toBe(true)
  })

  it('uses the same Claude window scope for soft-cap crossing and ordinary candidate evaluation', () => {
    const softCap = { weeklyPercent: 50 }
    const fableOnlyHigh = reading(
      'claude',
      { session: { usedPercent: 10 }, weekly: { usedPercent: 20 } },
      {
        fableWeekly: {
          usedPercent: 60,
          windowMinutes: 10_080,
          resetsAt: NOW + 24 * HOUR,
          resetDescription: null
        }
      }
    )
    const ordinaryDemand = { provider: 'claude' as const, scope: 'ordinary' as const }
    const ordinaryVerdict = evaluatePayerDemand(ordinaryDemand, fableOnlyHigh, NOW, {
      staleMs: STALE_MS,
      softCap
    })
    // Ordinary proactive checks must not trigger on fableWeekly when candidate selection ignores it.
    expect(ordinaryVerdict.status).toBe('room')
    expect(hasCrossedSoftUsageCap(fableOnlyHigh, softCap, NOW, { staleMs: STALE_MS })).toBe(false)

    // When evaluated under fable demand, both trigger and candidate checks treat it as soft-capped.
    const fableDemand = { provider: 'claude' as const, scope: 'fable' as const }
    const fableVerdict = evaluatePayerDemand(fableDemand, fableOnlyHigh, NOW, {
      staleMs: STALE_MS,
      softCap
    })
    expect(fableVerdict.status).toBe('spent')
    expect(fableVerdict.softCapped).toBe(true)
  })
})

describe('soft usage caps validation and normalization', () => {
  it('accepts integer percentages in 1..99 and rejects <=0, >=100, floats, and NaN', () => {
    expect(
      AccountSoftUsageCapSchema.safeParse({ sessionPercent: 1, weeklyPercent: 99 }).success
    ).toBe(true)
    expect(AccountSoftUsageCapSchema.safeParse({ sessionPercent: 30 }).success).toBe(true)
    for (const invalid of [0, -1, 100, 101, 30.5, Number.NaN, Number.POSITIVE_INFINITY, '30']) {
      expect(AccountSoftUsageCapSchema.safeParse({ sessionPercent: invalid }).success).toBe(false)
      expect(AccountSoftUsageCapSchema.safeParse({ weeklyPercent: invalid }).success).toBe(false)
    }
    expect(
      SoftUsageCapsSchema.safeParse({
        codex: { a: { sessionPercent: 30 }, b: { weeklyPercent: 60 } },
        claude: { c: { sessionPercent: 25, weeklyPercent: 50 } }
      }).success
    ).toBe(true)
    expect(SoftUsageCapsSchema.safeParse({ codex: { a: { sessionPercent: 100 } } }).success).toBe(
      false
    )
  })

  it('normalizes valid entries, drops invalid/empty entries, and prunes against managed rosters', () => {
    const normalized = normalizeSoftUsageCaps(
      {
        codex: {
          keep: { sessionPercent: 30, weeklyPercent: 100 },
          bad: { sessionPercent: 0, weeklyPercent: Number.NaN },
          gone: { sessionPercent: 25 }
        },
        claude: {
          c1: { weeklyPercent: 40 }
        },
        unknown: { x: { sessionPercent: 20 } }
      },
      { codex: [{ id: 'keep' }], claude: [{ id: 'c1' }] }
    )
    expect(normalized).toEqual({
      codex: { keep: { sessionPercent: 30 } },
      claude: { c1: { weeklyPercent: 40 } }
    })
    expect(readAccountSoftUsageCap({ softUsageCaps: normalized }, 'codex', 'keep')).toEqual({
      sessionPercent: 30
    })
    expect(
      readAccountSoftUsageCap({ softUsageCaps: normalized }, 'codex', 'missing')
    ).toBeUndefined()
    expect(withAccountSoftUsageCap(normalized.codex, 'keep', null)).toEqual({})
  })
})
