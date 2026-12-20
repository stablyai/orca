import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountStreamUsage } from './service-publication'
import { RateLimitServiceResultPolicy } from './service-result-policy'

vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))

class TestResultPolicy extends RateLimitServiceResultPolicy {
  protected getState(): Promise<RateLimitState> {
    return Promise.reject(new Error('unused'))
  }
  protected pushToRenderer(): void {}
  protected getStateForAccountStream(): Promise<AccountStreamUsage> {
    return Promise.reject(new Error('unused'))
  }
  protected isProviderUsageEnabled(): boolean {
    return true
  }
  apply(fresh: ProviderRateLimits, previous: ProviderRateLimits | null): ProviderRateLimits {
    return this.applyStalePolicy(fresh, previous)
  }
}

const START_MS = Date.parse('2026-11-30T12:00:00Z')
const grokSlot = (accountId: string) => ({ accountId, runtime: 'host' as const, wslDistro: null })

const grokCliWeeklyOk = (usedPercent: number, accountId: string): ProviderRateLimits => ({
  provider: 'grok',
  session: null,
  weekly: {
    usedPercent,
    windowMinutes: 10_080,
    resetsAt: START_MS + 86_400_000,
    resetDescription: 'Tomorrow'
  },
  updatedAt: Date.now(),
  error: null,
  status: 'ok',
  usageMetadata: {
    source: 'cli',
    authProvenance: `${accountId} (Premium)`,
    attemptedAccount: grokSlot(accountId)
  }
})

const grokTransientError = (): ProviderRateLimits => ({
  provider: 'grok',
  session: null,
  weekly: null,
  updatedAt: Date.now(),
  error: 'Grok CLI usage timed out',
  status: 'error',
  usageMetadata: { source: 'cli' }
})

const grokPlanRejection = (accountId?: string): ProviderRateLimits => ({
  provider: 'grok',
  session: null,
  weekly: null,
  updatedAt: Date.now(),
  error: 'Grok usage is not available yet for Grok Build 2.0 sign-ins',
  status: 'unavailable',
  usageMetadata: {
    unsupportedUsage: true,
    source: 'cli',
    failureKind: 'usage-unavailable',
    ...(accountId ? { attemptedAccount: grokSlot(accountId) } : {})
  }
})

describe('RateLimitServiceResultPolicy', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START_MS)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('preserves attemptedAccount across an unstamped transient error so same-account Grok plan rejection keeps quota while different-account and unstamped rejections clear it (#73964)', () => {
    const policy = new TestResultPolicy()
    const stampedOk = grokCliWeeklyOk(34, 'alice@x.test')

    const afterTransientError = policy.apply(grokTransientError(), stampedOk)
    expect(afterTransientError).toMatchObject({
      status: 'error',
      weekly: { usedPercent: 34 },
      error: 'Grok CLI usage timed out',
      usageMetadata: {
        source: 'cli',
        lastSuccessfulSource: 'cli',
        attemptedAccount: grokSlot('alice@x.test')
      }
    })

    expect(policy.apply(grokPlanRejection('alice@x.test'), afterTransientError)).toMatchObject({
      status: 'error',
      weekly: { usedPercent: 34 },
      usageMetadata: {
        unsupportedUsage: true,
        source: 'cli',
        failureKind: 'usage-unavailable',
        lastSuccessfulSource: 'cli',
        attemptedAccount: grokSlot('alice@x.test')
      }
    })

    expect(policy.apply(grokPlanRejection('bob@x.test'), afterTransientError)).toMatchObject({
      status: 'unavailable',
      weekly: null,
      usageMetadata: { attemptedAccount: grokSlot('bob@x.test') }
    })

    expect(policy.apply(grokPlanRejection(), afterTransientError)).toMatchObject({
      status: 'unavailable',
      weekly: null
    })
  })
})
