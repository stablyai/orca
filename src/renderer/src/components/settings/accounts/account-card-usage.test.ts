import { describe, expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  canOfferAccountReset,
  getNextAccountUsageResetAt,
  needsAccountUsageRefresh
} from './account-card-usage'
import {
  cachedUsageExpiryResetTimes,
  withoutElapsedUsedWindows
} from '../../status-bar/accounts/AccountUsageGauge'
import { getTightestUsageSection } from '../../status-bar/usage/usage-headline-sections'
import { canOfferReset } from '../../status-bar/usage/usage-row-actions'
import { getCodexResetProjection } from '../../status-bar/accounts/codex-switcher-projection'
import {
  applyLocalTargetReading,
  isSameRateLimitTarget,
  mergeRemoteProviderUsage
} from './use-accounts-pane-roster'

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

    // Fractional usage past reset time still warrants refresh
    expect(
      needsAccountUsageRefresh(
        reading({
          session: {
            usedPercent: 0.4,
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
      'missing-scope',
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

    // Retained exhausted window must not make Claude missing-scope refreshable; ok stays refreshable.
    const retainedWindow = {
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: NOW + HOUR,
      resetDescription: null
    }
    expect(
      needsAccountUsageRefresh(
        reading({
          provider: 'claude',
          session: retainedWindow,
          weekly: null,
          status: 'error',
          error: 'Usage unavailable',
          usageMetadata: { failureKind: 'missing-scope' }
        }),
        NOW
      )
    ).toBe(false)
    expect(
      needsAccountUsageRefresh(
        reading({
          provider: 'claude',
          session: retainedWindow,
          weekly: null,
          status: 'ok'
        }),
        NOW
      )
    ).toBe(true)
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

    // Claude without matching reset grants never offers reset
    expect(
      canOfferAccountReset({
        reading: { ...limitedWithCredits, provider: 'claude' },
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)

    // Claude with a matching grant at a hit limit (including 99.6% rounding to 100%) offers reset on active host cards
    const futureReset = Date.UTC(2099, 0, 1)
    const claudeWithGrant = reading({
      provider: 'claude',
      session: {
        usedPercent: 99.6,
        windowMinutes: 300,
        resetsAt: futureReset,
        resetDescription: null
      },
      rateLimitResetCredits: { availableCount: 2, nextExpiresAt: futureReset + 24 * HOUR },
      claudeResetGrants: {
        exhausted: [],
        grants: [
          {
            id: 'grant-session',
            kind: 'session',
            clears: ['five_hour'],
            resetsLeft: 2,
            endsAt: futureReset + 24 * HOUR
          }
        ]
      }
    })
    expect(
      canOfferAccountReset({
        reading: claudeWithGrant,
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(true)
    expect(
      canOfferAccountReset({
        reading: claudeWithGrant,
        isActive: false,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)
    expect(
      canOfferAccountReset({
        reading: {
          ...claudeWithGrant,
          session: {
            usedPercent: 99.4,
            windowMinutes: 300,
            resetsAt: futureReset,
            resetDescription: null
          }
        },
        isActive: true,
        isWsl: false,
        canRedeemReset: true
      })
    ).toBe(false)

    // Shared rule: Codex footer projection waits for a hit limit; Antigravity never offers a button
    const healthyCodex = reading({
      provider: 'codex',
      session: {
        usedPercent: 40,
        windowMinutes: 300,
        resetsAt: NOW + HOUR,
        resetDescription: null
      },
      rateLimitResetCredits: { availableCount: 2, nextExpiresAt: NOW + 24 * HOUR }
    })
    expect(getCodexResetProjection(healthyCodex, true).canRedeemReset).toBe(false)
    expect(getCodexResetProjection(limitedWithCredits, true).canRedeemReset).toBe(true)
    expect(
      canOfferReset(
        {
          ...limitedWithCredits,
          provider: 'antigravity'
        },
        { canRedeemReset: true }
      )
    ).toBe(false)
  })
})

describe('getNextAccountUsageResetAt', () => {
  it('returns the earliest future reset time across nonzero usage windows', () => {
    expect(getNextAccountUsageResetAt(null, NOW)).toBeNull()
    expect(
      getNextAccountUsageResetAt(
        reading({
          session: {
            usedPercent: 0,
            windowMinutes: 300,
            resetsAt: NOW + 10_000,
            resetDescription: null
          },
          weekly: {
            usedPercent: 0.4,
            windowMinutes: 10080,
            resetsAt: NOW + 60_000,
            resetDescription: null
          }
        }),
        NOW
      )
    ).toBe(NOW + 60_000)
    expect(
      getNextAccountUsageResetAt(
        reading({
          session: {
            usedPercent: 12,
            windowMinutes: 300,
            resetsAt: NOW + 30_000,
            resetDescription: null
          },
          weekly: {
            usedPercent: 40,
            windowMinutes: 10080,
            resetsAt: NOW + 10_000,
            resetDescription: null
          }
        }),
        NOW
      )
    ).toBe(NOW + 10_000)
    expect(
      getNextAccountUsageResetAt(
        reading({
          session: {
            usedPercent: 12,
            windowMinutes: 300,
            resetsAt: NOW - 1000,
            resetDescription: null
          },
          weekly: {
            usedPercent: 0,
            windowMinutes: 10080,
            resetsAt: NOW + 10_000,
            resetDescription: null
          }
        }),
        NOW
      )
    ).toBeNull()
  })
})

describe('mergeRemoteProviderUsage', () => {
  it('updates only the refreshed provider so overlapping Claude and Codex refreshes do not revert each other', () => {
    const freshCodex = reading({
      provider: 'codex',
      session: { usedPercent: 20, windowMinutes: 300, resetsAt: NOW + HOUR, resetDescription: null }
    })
    const staleCodex = reading({
      provider: 'codex',
      session: {
        usedPercent: 100,
        windowMinutes: 300,
        resetsAt: NOW + HOUR,
        resetDescription: null
      }
    })
    const freshClaude = reading({
      provider: 'claude',
      session: { usedPercent: 15, windowMinutes: 300, resetsAt: NOW + HOUR, resetDescription: null }
    })
    const current = {
      ...createEmptyRateLimitState(),
      codex: freshCodex,
      inactiveCodexAccounts: [
        { accountId: 'b', rateLimits: freshCodex, updatedAt: NOW, isFetching: false }
      ]
    }
    const claudeReply = {
      ...createEmptyRateLimitState(),
      claude: freshClaude,
      codex: staleCodex,
      inactiveClaudeAccounts: [
        { accountId: 'c', rateLimits: freshClaude, updatedAt: NOW, isFetching: false }
      ],
      inactiveCodexAccounts: []
    }
    const merged = mergeRemoteProviderUsage(current, 'claude', claudeReply)
    expect(merged?.claude?.session?.usedPercent).toBe(15)
    expect(merged?.inactiveClaudeAccounts).toHaveLength(1)
    expect(merged?.codex?.session?.usedPercent).toBe(20)
    expect(merged?.inactiveCodexAccounts).toHaveLength(1)
  })
})

describe('isSameRateLimitTarget and applyLocalTargetReading', () => {
  it('matches targets case-insensitively and separates host from WSL', () => {
    expect(
      isSameRateLimitTarget(
        { runtime: 'host', wslDistro: null },
        { runtime: 'host', wslDistro: null }
      )
    ).toBe(true)
    expect(
      isSameRateLimitTarget(
        { runtime: 'wsl', wslDistro: 'Ubuntu' },
        { runtime: 'wsl', wslDistro: 'ubuntu' }
      )
    ).toBe(true)
    expect(
      isSameRateLimitTarget(
        { runtime: 'host', wslDistro: null },
        { runtime: 'wsl', wslDistro: 'Ubuntu' }
      )
    ).toBe(false)
    expect(
      isSameRateLimitTarget(
        { runtime: 'wsl', wslDistro: 'Ubuntu' },
        { runtime: 'wsl', wslDistro: 'Debian' }
      )
    ).toBe(false)
  })

  it('keeps the previous good reading when a non-live target refresh fails for the same slot', () => {
    const slot = { accountId: 'acc-1', runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const okReading = reading({
      provider: 'claude',
      usageMetadata: { readingAccount: slot }
    })
    const errReading = reading({
      provider: 'claude',
      session: null,
      weekly: null,
      status: 'error',
      error: 'timeout',
      usageMetadata: { attemptedAccount: slot }
    })
    const afterOk = applyLocalTargetReading({ claude: null, codex: null }, 'claude', okReading)
    expect(afterOk.claude).toBe(okReading)
    const afterErr = applyLocalTargetReading(afterOk, 'claude', errReading)
    expect(afterErr.claude).toBe(okReading)

    // Auth failures must replace the stale reading instead of keeping the old gauge and Refresh button.
    for (const failureKind of ['stale-token', 'missing-credentials'] as const) {
      const authErr = reading({
        provider: 'claude',
        session: null,
        weekly: null,
        status: 'error',
        error: 'sign in',
        usageMetadata: { attemptedAccount: slot, failureKind }
      })
      expect(applyLocalTargetReading(afterOk, 'claude', authErr).claude).toBe(authErr)
    }
  })
})

describe('withoutElapsedUsedWindows', () => {
  it('drops elapsed used buckets while keeping future and 0% buckets', () => {
    const staleBucket = {
      id: 'gemini-weekly',
      name: 'Gemini Weekly',
      group: 'Gemini',
      usedPercent: 100,
      windowMinutes: 10080,
      resetsAt: NOW - HOUR,
      resetDescription: null
    }
    const freshBucket = {
      id: 'gemini-5h',
      name: 'Gemini 5h',
      group: 'Gemini',
      usedPercent: 31,
      windowMinutes: 300,
      resetsAt: NOW + HOUR,
      resetDescription: null
    }
    const zeroElapsedBucket = {
      id: 'claude-5h',
      name: 'Claude 5h',
      group: 'Claude',
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: NOW - HOUR,
      resetDescription: null
    }
    const filtered = withoutElapsedUsedWindows(
      reading({
        provider: 'antigravity',
        session: { ...staleBucket },
        weekly: { ...freshBucket },
        buckets: [staleBucket, freshBucket, zeroElapsedBucket]
      }),
      NOW
    )
    expect(filtered.session).toBeNull()
    expect(filtered.weekly).toMatchObject({ usedPercent: 31 })
    expect(filtered.buckets?.map((bucket) => bucket.id)).toEqual(['gemini-5h', 'claude-5h'])
  })

  it('preserves Antigravity pool scope when primary buckets expire and keeps single-pool readings', () => {
    const expiredGemini = {
      id: 'gemini-5h',
      name: 'Gemini 5h',
      group: 'Gemini',
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: NOW - 1000,
      resetDescription: null
    }
    const freshThirdParty = {
      id: 'claude-5h',
      name: 'Claude 5h',
      group: 'Claude',
      usedPercent: 30,
      windowMinutes: 300,
      resetsAt: NOW + HOUR,
      resetDescription: null
    }
    const mixedFiltered = withoutElapsedUsedWindows(
      reading({
        provider: 'antigravity',
        session: expiredGemini,
        weekly: null,
        buckets: [expiredGemini, freshThirdParty]
      }),
      NOW
    )
    expect(mixedFiltered.buckets).toEqual([])
    expect(mixedFiltered.session).toBeNull()
    expect(getTightestUsageSection(mixedFiltered)).toBeNull()

    const singlePoolFiltered = withoutElapsedUsedWindows(
      reading({
        provider: 'antigravity',
        session: freshThirdParty,
        weekly: null,
        buckets: [freshThirdParty]
      }),
      NOW
    )
    expect(singlePoolFiltered.buckets?.map((bucket) => bucket.id)).toEqual(['claude-5h'])
    expect(getTightestUsageSection(singlePoolFiltered)?.window.usedPercent).toBe(30)
  })
})

describe('cachedUsageExpiryResetTimes', () => {
  it('includes secondary bucket reset times even when primary windows have no reset time', () => {
    const geminiNoReset = {
      id: 'gemini-5h',
      name: 'Gemini 5h',
      group: 'Gemini',
      usedPercent: 20,
      windowMinutes: 300,
      resetsAt: null,
      resetDescription: null
    }
    const thirdPartyFuture = {
      id: 'claude-5h',
      name: 'Claude 5h',
      group: 'Claude',
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: NOW + HOUR,
      resetDescription: null
    }
    expect(
      cachedUsageExpiryResetTimes(
        reading({
          provider: 'antigravity',
          session: null,
          weekly: null,
          buckets: [geminiNoReset, thirdPartyFuture]
        })
      )
    ).toEqual([NOW + HOUR])
  })
})
