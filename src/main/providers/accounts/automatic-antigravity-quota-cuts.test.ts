import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey } from '../../antigravity/accounts/agy-quota-group'
import type { StoredAntigravityAccount } from '../../antigravity/accounts/native-account-store'
import { resolveAgySwitchCandidate } from './automatic-antigravity-quota-cuts'

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const STALE_MS = 10 * MINUTE
const TARGET = { runtime: 'host', wslDistro: null } as const

function bucket(id: string, usedPercent: number, resetsAt: number | null): RateLimitBucket {
  return {
    id,
    name: id,
    group: id.startsWith('gemini-') ? 'Gemini' : 'Third-party',
    usedPercent,
    windowMinutes: id.endsWith('5h') ? 300 : 10_080,
    resetsAt,
    resetDescription: null
  }
}

function reading(
  buckets: RateLimitBucket[],
  updatedAt = NOW - MINUTE,
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets,
    updatedAt,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function account(
  id: string,
  rateLimits?: ProviderRateLimits,
  source: 'active' | 'inactive' = 'active'
): { account: StoredAntigravityAccount } {
  return {
    account: {
      id,
      email: `${id}@example.invalid`,
      subject: id,
      credentials: id,
      authMethod: 'consumer',
      createdAt: NOW - DAY,
      updatedAt: NOW - DAY,
      ...(rateLimits ? { usage: [{ target: TARGET, rateLimits, source }] } : {})
    }
  }
}

// Guards against auto-switch reporting all Antigravity accounts exhausted when a backup account
// has already recovered (even with an unchanged scheduled reset timestamp) while a stale cooldown stands.
describe('resolveAgySwitchCandidate cooldown recovery', () => {
  it('selects a cooled-down backup when a fresh trusted poll shows room even with the same reset time', () => {
    const weeklyReset = NOW + DAY
    const cooldowns = { [agyCooldownKey('a', 'gemini')]: weeklyReset }
    const backups = [
      account(
        'a',
        reading([bucket('gemini-5h', 0, NOW + 4 * HOUR), bucket('gemini-weekly', 0, weeklyReset)])
      )
    ]

    expect(resolveAgySwitchCandidate(backups, cooldowns, 'gemini', TARGET, NOW, STALE_MS)).toEqual({
      candidate: { accountId: 'a', label: 'a@example.invalid' }
    })
  })

  it('keeps blocking a cooled-down backup when the five-hour window is still exhausted despite weekly recovery', () => {
    const weeklyReset = NOW + DAY
    const cooldowns = { [agyCooldownKey('a', 'gemini')]: weeklyReset }
    const backups = [
      account(
        'a',
        reading([bucket('gemini-5h', 100, NOW + 2 * HOUR), bucket('gemini-weekly', 0, weeklyReset)])
      )
    ]

    expect(resolveAgySwitchCandidate(backups, cooldowns, 'gemini', TARGET, NOW, STALE_MS)).toEqual({
      reason: 'all-cooling-down'
    })
  })

  it('keeps the persisted cooldown when readings are missing, stale, errored, future-dated, or unrelated', () => {
    const cooldowns = { [agyCooldownKey('a', 'gemini')]: NOW + DAY }
    const goodGemini = [
      bucket('gemini-5h', 0, NOW + 4 * HOUR),
      bucket('gemini-weekly', 0, NOW + DAY)
    ]
    const cases: (ProviderRateLimits | undefined)[] = [
      undefined,
      reading(goodGemini, NOW - STALE_MS - 1),
      reading(goodGemini, NOW - MINUTE, { error: 'rate limited' }),
      reading(goodGemini, NOW - MINUTE, { status: 'error' }),
      reading(goodGemini, NOW + MINUTE),
      reading([bucket('3p-5h', 0, NOW + 4 * HOUR)]),
      reading([])
    ]

    for (const rateLimits of cases) {
      expect(
        resolveAgySwitchCandidate(
          [account('a', rateLimits)],
          cooldowns,
          'gemini',
          TARGET,
          NOW,
          STALE_MS
        )
      ).toEqual({ reason: 'all-cooling-down' })
    }
  })

  it('preserves account isolation and requires all matching buckets for group all', () => {
    const cooldowns = {
      [agyCooldownKey('a', 'gemini')]: NOW + DAY,
      [agyCooldownKey('b', 'gemini')]: NOW + DAY
    }
    const backups = [
      account('a', reading([bucket('gemini-5h', 100, NOW + HOUR)])),
      account(
        'b',
        reading([
          bucket('gemini-5h', 0, NOW + 4 * HOUR),
          bucket('gemini-weekly', 64, NOW + DAY),
          bucket('3p-5h', 100, NOW + 2 * HOUR)
        ])
      )
    ]

    expect(resolveAgySwitchCandidate(backups, cooldowns, 'gemini', TARGET, NOW, STALE_MS)).toEqual({
      candidate: { accountId: 'b', label: 'b@example.invalid' }
    })
    expect(resolveAgySwitchCandidate(backups, cooldowns, 'all', TARGET, NOW, STALE_MS)).toEqual({
      reason: 'all-cooling-down'
    })
  })
})
