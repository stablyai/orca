import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  encodeAccountCooldownKey,
  hostCooldownPayer
} from '#shared/agent-accounts/account-cooldown-codec'
import { evaluatePayerDemand } from '#shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  LOCAL_USAGE_READINGS_HOST_ID
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import {
  cooldownHolds,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '#shared/settings/account-fallback-cooldowns'
import { UsageReadingsStore } from '../../rate-limits/readings/usage-readings-store'
import { UsageReadingHistory } from '../../rate-limits/service/usage-reading-history'
import { detectAntigravityTerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit-detect'
import { applyAntigravityQuotaLimitHits } from './antigravity-quota-limit-usage'
import { AntigravityLoginReader } from './native-account-login-view'
import {
  seedAntigravityCachedUsage,
  type AntigravityUsageReadDeps
} from './native-account-usage-reading'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { withStoredAntigravityReading } from './native-account-usage-schema'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.parse('2027-01-01T07:14:03.000Z')
const HOST = { runtime: 'host' as const, wslDistro: null }

function preLimitReading(
  updatedAt: number,
  {
    sessionUsed = 98,
    weeklyUsed = 50,
    sessionReset = NOW + 2 * HOUR,
    weeklyReset = NOW + 6 * DAY,
    thirdPartyUsed = 40
  }: {
    sessionUsed?: number
    weeklyUsed?: number
    sessionReset?: number
    weeklyReset?: number
    thirdPartyUsed?: number
  } = {}
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: {
      usedPercent: sessionUsed,
      windowMinutes: 300,
      resetsAt: sessionReset,
      resetDescription: null
    },
    weekly: {
      usedPercent: weeklyUsed,
      windowMinutes: 10_080,
      resetsAt: weeklyReset,
      resetDescription: null
    },
    buckets: [
      {
        id: 'gemini-weekly',
        name: 'Gemini Models · Weekly',
        group: 'Gemini Models',
        windowName: 'Weekly Limit Remaining',
        usedPercent: weeklyUsed,
        windowMinutes: 10_080,
        resetsAt: weeklyReset,
        resetDescription: null
      },
      {
        id: 'gemini-5h',
        name: 'Gemini Models · Five Hour',
        group: 'Gemini Models',
        windowName: 'Five Hour Limit Remaining',
        usedPercent: sessionUsed,
        windowMinutes: 300,
        resetsAt: sessionReset,
        resetDescription: null
      },
      {
        id: '3p-weekly',
        name: 'Claude and GPT models',
        group: 'Claude and GPT models',
        windowName: 'Weekly Limit Remaining',
        usedPercent: thirdPartyUsed,
        windowMinutes: 10_080,
        resetsAt: NOW + 5 * DAY,
        resetDescription: null
      }
    ],
    updatedAt,
    error: null,
    status: 'ok'
  }
}

describe('applyAntigravityQuotaLimitHits', () => {
  it('promotes a stale 98% Gemini 5h bucket to 100% while preserving updatedAt and sibling 3p cooldowns', () => {
    const baseUpdatedAt = NOW - HOUR
    const resetAt = NOW + 2 * HOUR + 5 * MINUTE
    const next = applyAntigravityQuotaLimitHits(preLimitReading(baseUpdatedAt), [
      {
        group: 'gemini',
        window: 'session',
        explicitResetsAt: resetAt,
        fallbackResetsAt: resetAt,
        at: NOW
      }
    ])

    expect(next?.updatedAt).toBe(baseUpdatedAt)
    expect(next?.usageMetadata?.projectedQuotaHit).toBe(true)
    expect(next?.session).toMatchObject({ usedPercent: 100, windowMinutes: 300, resetsAt: resetAt })
    expect(next?.weekly).toMatchObject({ usedPercent: 50, windowMinutes: 10_080 })
    expect(next?.buckets).toEqual([
      expect.objectContaining({ id: 'gemini-weekly', usedPercent: 50 }),
      expect.objectContaining({ id: 'gemini-5h', usedPercent: 100, resetsAt: resetAt }),
      expect.objectContaining({ id: '3p-weekly', usedPercent: 40 })
    ])

    const payer = hostCooldownPayer('antigravity', 'acct-a')
    expect(payer).toBeDefined()
    const key3p = encodeAccountCooldownKey('antigravity', payer!, 'a.3p')!
    const refused3pAt = NOW - 5 * MINUTE
    const cooldownState = {
      accountCooldowns: { antigravity: { [key3p]: NOW + 4 * HOUR } },
      accountFallbackCooldowns: {
        antigravity: { [key3p]: refused3pAt + DEFAULT_ACCOUNT_COOLDOWN_MS }
      }
    }
    expect(cooldownHolds(cooldownState, 'antigravity', key3p, next, NOW)).toBe(true)
    expect(
      evaluatePayerDemand({ provider: 'antigravity', scope: '3p' }, next, NOW, {
        staleMs: 10 * MINUTE
      }).status
    ).toBe('unknown')
    expect(
      evaluatePayerDemand({ provider: 'antigravity', scope: 'gemini' }, next, NOW, {
        staleMs: 10 * MINUTE
      }).status
    ).toBe('spent')
  })

  it('honors an explicit weekly window even when the reset is within 5 hours or absent', () => {
    const base = preLimitReading(NOW - 5 * MINUTE, {
      sessionUsed: 12,
      weeklyUsed: 98,
      weeklyReset: NOW + 3 * HOUR
    })
    const next = applyAntigravityQuotaLimitHits(base, [
      {
        group: 'gemini',
        window: 'weekly',
        explicitResetsAt: null,
        fallbackResetsAt: NOW + 5 * HOUR,
        at: NOW
      }
    ])

    expect(next?.weekly).toMatchObject({ usedPercent: 100, resetsAt: NOW + 3 * HOUR })
    expect(next?.session).toMatchObject({ usedPercent: 12 })
    expect(next?.buckets?.find((b) => b.id === 'gemini-weekly')).toMatchObject({ usedPercent: 100 })
    expect(next?.buckets?.find((b) => b.id === 'gemini-5h')).toMatchObject({ usedPercent: 12 })
  })

  it('uses the unique weekly reset for an unnamed refusal without changing the 5h bucket', () => {
    const base = preLimitReading(NOW - MINUTE, {
      sessionUsed: 22,
      weeklyUsed: 99,
      sessionReset: NOW + 4 * HOUR,
      weeklyReset: NOW + HOUR
    })
    const hit = {
      group: 'gemini' as const,
      explicitResetsAt: NOW + HOUR,
      fallbackResetsAt: NOW + HOUR,
      at: NOW
    }
    const next = applyAntigravityQuotaLimitHits(base, [hit])
    expect(next?.session).toMatchObject({ usedPercent: 22, resetsAt: NOW + 4 * HOUR })
    expect(next?.weekly).toMatchObject({ usedPercent: 100, resetsAt: NOW + HOUR })

    const named = applyAntigravityQuotaLimitHits(base, [{ ...hit, window: 'session' }])
    expect(named?.session).toMatchObject({ usedPercent: 100, resetsAt: NOW + HOUR })
    expect(named?.weekly?.usedPercent).toBe(99)
  })

  it('skips an unnamed refusal if the original group has no unique matching reset', () => {
    const base = preLimitReading(NOW - MINUTE, {
      sessionReset: NOW + HOUR,
      weeklyReset: NOW + HOUR
    })
    const hit = {
      group: 'gemini' as const,
      explicitResetsAt: NOW + HOUR,
      fallbackResetsAt: NOW + HOUR,
      at: NOW
    }
    expect(applyAntigravityQuotaLimitHits(base, [hit])).toBeNull()
    expect(applyAntigravityQuotaLimitHits(null, [hit])).toBeNull()
    // Only the other group's weekly bucket resets in five days.
    expect(
      applyAntigravityQuotaLimitHits(base, [{ ...hit, explicitResetsAt: NOW + 5 * DAY }])
    ).toBeNull()
  })

  it('projects both joined 5h and weekly refusals regardless of order', () => {
    const base = preLimitReading(NOW - 5 * MINUTE, { sessionUsed: 98, weeklyUsed: 98 })
    const hit5h = {
      group: 'gemini' as const,
      explicitResetsAt: NOW + 2 * HOUR,
      fallbackResetsAt: NOW + 2 * HOUR,
      at: NOW
    }
    const hitWeekly = {
      group: 'gemini' as const,
      window: 'weekly' as const,
      explicitResetsAt: NOW + 6 * DAY,
      fallbackResetsAt: NOW + 6 * DAY,
      at: NOW
    }

    const first = applyAntigravityQuotaLimitHits(base, [hit5h, hitWeekly])
    const second = applyAntigravityQuotaLimitHits(base, [hitWeekly, hit5h])
    for (const result of [first, second]) {
      expect(result?.buckets?.find((b) => b.id === 'gemini-5h')).toMatchObject({ usedPercent: 100 })
      expect(result?.buckets?.find((b) => b.id === 'gemini-weekly')).toMatchObject({
        usedPercent: 100
      })
    }

    // Weekly-only reading + 5h refusal with reset 1 minute away must leave weekly untouched.
    const weeklyOnly = preLimitReading(NOW - 5 * MINUTE, {
      weeklyUsed: 27,
      weeklyReset: NOW + 121 * MINUTE
    })
    weeklyOnly.session = null
    weeklyOnly.buckets = weeklyOnly.buckets!.filter((b) => b.id !== 'gemini-5h')
    const projected5h = applyAntigravityQuotaLimitHits(weeklyOnly, [
      {
        group: 'gemini',
        window: 'session',
        explicitResetsAt: NOW + 120 * MINUTE,
        fallbackResetsAt: NOW + 120 * MINUTE,
        at: NOW
      }
    ])
    expect(projected5h?.buckets?.find((b) => b.id === 'gemini-weekly')).toMatchObject({
      usedPercent: 27,
      resetsAt: NOW + 121 * MINUTE
    })
    expect(projected5h?.buckets?.find((b) => b.id === 'gemini-5h')).toMatchObject({
      usedPercent: 100,
      resetsAt: NOW + 120 * MINUTE
    })

    // Empty cache + joined weekly (+121m) and 5h (+120m) produces both buckets in either order.
    const emptyHitW = {
      group: 'gemini' as const,
      window: 'weekly' as const,
      explicitResetsAt: NOW + 121 * MINUTE,
      fallbackResetsAt: NOW + 121 * MINUTE,
      at: NOW
    }
    const emptyHit5 = {
      group: 'gemini' as const,
      window: 'session' as const,
      explicitResetsAt: NOW + 120 * MINUTE,
      fallbackResetsAt: NOW + 120 * MINUTE,
      at: NOW
    }
    for (const joined of [
      applyAntigravityQuotaLimitHits(null, [emptyHitW, emptyHit5]),
      applyAntigravityQuotaLimitHits(null, [emptyHit5, emptyHitW])
    ]) {
      expect(joined?.buckets?.find((b) => b.id === 'gemini-weekly')).toMatchObject({
        usedPercent: 100,
        resetsAt: NOW + 121 * MINUTE
      })
      expect(joined?.buckets?.find((b) => b.id === 'gemini-5h')).toMatchObject({
        usedPercent: 100,
        resetsAt: NOW + 120 * MINUTE
      })
    }

    // Same-window joined refusals deterministically keep the later reset regardless of order.
    const hit180 = {
      group: 'gemini' as const,
      window: 'session' as const,
      explicitResetsAt: NOW + 180 * MINUTE,
      fallbackResetsAt: NOW + 180 * MINUTE,
      at: NOW
    }
    const hit119 = {
      group: 'gemini' as const,
      window: 'session' as const,
      explicitResetsAt: NOW + 119 * MINUTE,
      fallbackResetsAt: NOW + 119 * MINUTE,
      at: NOW - MINUTE
    }
    for (const merged of [
      applyAntigravityQuotaLimitHits(base, [hit180, hit119]),
      applyAntigravityQuotaLimitHits(base, [hit119, hit180])
    ]) {
      expect(merged?.session).toMatchObject({ usedPercent: 100, resetsAt: NOW + 180 * MINUTE })
      expect(merged?.buckets?.find((b) => b.id === 'gemini-5h')).toMatchObject({
        usedPercent: 100,
        resetsAt: NOW + 180 * MINUTE
      })
    }
  })

  it('never extends a confirmed reset with a concurrent fallback estimate', () => {
    const estimate = {
      group: 'gemini' as const,
      window: 'session' as const,
      explicitResetsAt: null,
      fallbackResetsAt: NOW + 5 * HOUR,
      at: NOW
    }
    const confirmed = { ...estimate, explicitResetsAt: NOW + 10 * MINUTE }
    for (const hits of [
      [estimate, confirmed],
      [confirmed, estimate]
    ]) {
      const next = applyAntigravityQuotaLimitHits(null, hits)
      expect(next?.session).toMatchObject({ usedPercent: 100, resetsAt: NOW + 10 * MINUTE })
    }
  })

  it('preserves weekly window on terminal Antigravity quota detection', () => {
    const limit = detectAntigravityTerminalUsageLimit(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: detectAntigravityTerminalUsageLimit reads only model, turnEndDisposition, and mainAgent.
      {
        agentType: 'antigravity',
        model: 'gemini-4-neon-high',
        mainAgent: {
          outcome: 'failure',
          stateStartedAt: NOW,
          failure: { message: '⚠ Weekly quota reached.' }
        }
      } as Parameters<typeof detectAntigravityTerminalUsageLimit>[0],
      NOW
    )
    expect(limit).toMatchObject({ group: 'gemini', window: 'weekly' })
  })
})

describe('seedAntigravityCachedUsage with quotaHits', () => {
  function makeDeps(initialVault: AntigravityAccountVault): {
    deps: AntigravityUsageReadDeps
    getVault: () => AntigravityAccountVault
  } {
    let vault = structuredClone(initialVault)
    const store: AntigravityAccountStore = {
      read: async () => structuredClone(vault),
      write: async (next) => {
        vault = structuredClone(next)
      }
    }
    const backend = {
      read: async () => null
    }
    const resolveLogin: AntigravityUsageReadDeps['resolveLogin'] = () => ({ status: 'none' })
    const deps: AntigravityUsageReadDeps = {
      store,
      backend,
      logins: new AntigravityLoginReader(backend, store, resolveLogin),
      accountSwitchingEnabled: () => true,
      parseCredential: () => {
        throw new Error('unused')
      },
      resolveLogin,
      savedAccounts: { loaded: true }
    }
    return { deps, getVault: () => vault }
  }

  function makeAccount() {
    return {
      id: 'acct-a',
      authMethod: 'consumer' as const,
      subject: null,
      email: 'a@example.com',
      credentials: '{}',
      createdAt: NOW - DAY,
      updatedAt: NOW - DAY
    }
  }

  it('tags projected vault readings so UsageReadingHistory skips overwriting prior chart points', async () => {
    const savedAccount = makeAccount()
    const vault: AntigravityAccountVault = {
      selectedAccountId: 'acct-b',
      accounts: [
        {
          ...savedAccount,
          usage: withStoredAntigravityReading(
            savedAccount,
            HOST,
            preLimitReading(NOW - HOUR, { sessionUsed: 98 }),
            'active'
          )
        }
      ]
    }
    const { deps } = makeDeps(vault)
    const accounts = await seedAntigravityCachedUsage(deps, HOST, 'acct-a', null, [
      {
        group: 'gemini',
        explicitResetsAt: NOW + 2 * HOUR,
        fallbackResetsAt: NOW + 2 * HOUR,
        at: NOW
      }
    ])

    expect(accounts[0]?.rateLimits?.updatedAt).toBe(NOW - HOUR)
    expect(accounts[0]?.rateLimits?.usageMetadata?.projectedQuotaHit).toBe(true)
    expect(accounts[0]?.rateLimits?.session).toMatchObject({ usedPercent: 100 })

    const dir = mkdtempSync(join(tmpdir(), 'agy-quota-history-'))
    const store = new UsageReadingsStore(join(dir, 'readings.json'), { now: () => NOW })
    try {
      const history = new UsageReadingHistory(() => true)
      history.store = store
      history.record(preLimitReading(NOW - HOUR, { sessionUsed: 98 }), 'acct-a')
      history.recordAntigravity(accounts)
      history.record(accounts[0]?.rateLimits, 'acct-a')
      const snapshot = await history.getSnapshot()
      const key = buildUsageReadingSeriesKey(
        LOCAL_USAGE_READINGS_HOST_ID,
        'antigravity',
        'acct-a',
        'gemini-5h'
      )
      expect(snapshot.series[key]?.points).toEqual([
        [Math.floor((NOW - HOUR) / 1000), 98, Math.floor((NOW + 2 * HOUR) / 1000)]
      ])
    } finally {
      await store.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never overwrites a fresher stored post-refusal reading with an older quota hit', async () => {
    const savedAccount = makeAccount()
    const fresher = preLimitReading(NOW + MINUTE, { sessionUsed: 12 })
    const vault: AntigravityAccountVault = {
      selectedAccountId: 'acct-b',
      accounts: [
        {
          ...savedAccount,
          usage: withStoredAntigravityReading(savedAccount, HOST, fresher, 'active')
        }
      ]
    }
    const { deps } = makeDeps(vault)
    const accounts = await seedAntigravityCachedUsage(deps, HOST, 'acct-a', null, [
      {
        group: 'gemini',
        explicitResetsAt: NOW + 2 * HOUR,
        fallbackResetsAt: NOW + 2 * HOUR,
        at: NOW
      }
    ])

    expect(accounts[0]?.rateLimits?.updatedAt).toBe(NOW + MINUTE)
    expect(accounts[0]?.rateLimits?.session).toMatchObject({ usedPercent: 12 })
    expect(accounts[0]?.rateLimits?.usageMetadata?.projectedQuotaHit).toBeUndefined()
  })

  it('persists a fresher incoming post-refusal reading and clears projected status', async () => {
    const savedAccount = makeAccount()
    const vault: AntigravityAccountVault = {
      selectedAccountId: 'acct-b',
      accounts: [
        {
          ...savedAccount,
          usage: withStoredAntigravityReading(
            savedAccount,
            HOST,
            preLimitReading(NOW - 3 * MINUTE, { sessionUsed: 100 }),
            'active',
            true
          )
        }
      ]
    }
    const { deps, getVault } = makeDeps(vault)
    const fresherIncoming = preLimitReading(NOW + MINUTE, { sessionUsed: 12 })
    const accounts = await seedAntigravityCachedUsage(deps, HOST, 'acct-a', fresherIncoming, [
      {
        group: 'gemini',
        explicitResetsAt: NOW + 2 * HOUR,
        fallbackResetsAt: NOW + 2 * HOUR,
        at: NOW
      }
    ])

    expect(accounts[0]?.rateLimits?.updatedAt).toBe(NOW + MINUTE)
    expect(accounts[0]?.rateLimits?.session).toMatchObject({ usedPercent: 12 })
    expect(accounts[0]?.rateLimits?.usageMetadata?.projectedQuotaHit).toBeUndefined()

    const saved = getVault().accounts[0]?.usage?.[0]
    expect(saved?.rateLimits).toMatchObject({
      updatedAt: NOW + MINUTE,
      session: { usedPercent: 12 }
    })
    expect(saved?.projected).toBeUndefined()
    expect(saved?.rateLimits.usageMetadata?.projectedQuotaHit).toBeUndefined()
  })
})
