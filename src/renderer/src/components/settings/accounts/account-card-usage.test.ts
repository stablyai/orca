import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { canOfferAccountReset, needsAccountUsageRefresh } from './account-card-usage'

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0)
const HOUR = 60 * 60 * 1000

function reading(overrides: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'codex',
    session: {
      usedPercent: 23,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: 18,
      windowMinutes: 10080,
      resetsAt: NOW + 48 * HOUR,
      resetDescription: null
    },
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

describe('needsAccountUsageRefresh', () => {
  it('returns true only when a window hit 100%, a used window passed resetsAt, or a retryable read error occurred', () => {
    expect(needsAccountUsageRefresh(null, NOW)).toBe(false)
    expect(needsAccountUsageRefresh(reading(), NOW)).toBe(false)

    // Window at 100%
    expect(
      needsAccountUsageRefresh(
        reading({
          session: {
            usedPercent: 100,
            windowMinutes: 300,
            resetsAt: NOW + HOUR,
            resetDescription: null
          }
        }),
        NOW
      )
    ).toBe(true)

    // Used window past reset time
    expect(
      needsAccountUsageRefresh(
        reading({
          session: {
            usedPercent: 42,
            windowMinutes: 300,
            resetsAt: NOW - 1000,
            resetDescription: null
          }
        }),
        NOW
      )
    ).toBe(true)

    // 0% window past reset time does not warrant refresh
    expect(
      needsAccountUsageRefresh(
        reading({
          session: {
            usedPercent: 0,
            windowMinutes: 300,
            resetsAt: NOW - 1000,
            resetDescription: null
          }
        }),
        NOW
      )
    ).toBe(false)

    // Retryable failures: Refresh failed & Network issue
    expect(
      needsAccountUsageRefresh(
        reading({
          provider: 'claude',
          session: null,
          weekly: null,
          status: 'error',
          error: 'HTTP 500',
          usageMetadata: { failureKind: 'server' }
        }),
        NOW
      )
    ).toBe(true)
    expect(
      needsAccountUsageRefresh(
        reading({
          provider: 'codex',
          session: null,
          weekly: null,
          status: 'error',
          error: 'ECONNRESET',
          usageMetadata: { failureKind: 'network' }
        }),
        NOW
      )
    ).toBe(true)

    // Non-retryable states: waiting for CLI, sign-in required, rate-limited ("Limited")
    for (const failureKind of [
      'stale-token',
      'missing-credentials',
      'rate-limited',
      'no-subscription'
    ] as const) {
      expect(
        needsAccountUsageRefresh(
          reading({
            provider: 'claude',
            session: null,
            weekly: null,
            status: 'error',
            error: 'err',
            usageMetadata: { failureKind }
          }),
          NOW
        )
      ).toBe(false)
    }
  })
})

describe('canOfferAccountReset', () => {
  const limitedWithCredits = reading({
    provider: 'codex',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: NOW + HOUR, resetDescription: null },
    rateLimitResetCredits: { availableCount: 2, nextExpiresAt: null }
  })

  it('requires active non-WSL Codex at 100% with available credits and a capable owner', () => {
    expect(
      canOfferAccountReset({
        reading: limitedWithCredits,
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(true)

    // Inactive account
    expect(
      canOfferAccountReset({
        reading: limitedWithCredits,
        isActive: false,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)

    // WSL runtime
    expect(
      canOfferAccountReset({
        reading: limitedWithCredits,
        isActive: true,
        isWsl: true,
        canRedeemReset: true
      })
    ).toBe(false)

    // Older remote host / unredeemable owner
    expect(
      canOfferAccountReset({
        reading: limitedWithCredits,
        isActive: true,
        isWsl: false,
        canRedeemReset: false
      })
    ).toBe(false)

    // Not at 100%
    expect(
      canOfferAccountReset({
        reading: reading({ rateLimitResetCredits: { availableCount: 2, nextExpiresAt: null } }),
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)

    // Zero credits
    expect(
      canOfferAccountReset({
        reading: {
          ...limitedWithCredits,
          rateLimitResetCredits: { availableCount: 0, nextExpiresAt: null }
        },
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)

    // Claude never offers reset
    expect(
      canOfferAccountReset({
        reading: { ...limitedWithCredits, provider: 'claude' },
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)
  })
})
