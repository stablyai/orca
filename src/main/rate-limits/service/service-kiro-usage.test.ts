import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { fetchKiroRateLimits } from '../providers/kiro/kiro-usage-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/kiro/kiro-usage-fetcher', () => ({ fetchKiroRateLimits: vi.fn() }))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock(import('./service-window-lifecycle'), async (importOriginal) => ({
  ...(await importOriginal()),
  readPersistedCredentialFlags: async () => ({
    minimaxCookieConfigured: false,
    minimaxApiKeyConfigured: false,
    zcodePlanApiKeyConfigured: false,
    deepseekApiKeyConfigured: false
  })
}))

const START_MS = Date.UTC(2026, 10, 2)

function kiroFailure(account: string): ProviderRateLimits {
  return {
    provider: 'kiro',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    status: 'error',
    error: 'Kiro usage request failed (500)',
    usageMetadata: { source: 'oauth', failureKind: 'server', authProvenance: account }
  }
}

describe('RateLimitService Kiro usage', () => {
  let service: RateLimitService
  let visible: boolean

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: START_MS })
    vi.mocked(fetchKiroRateLimits).mockReset()
    visible = true
    service = new RateLimitService()
    service.setProviderUsagePolicyResolver((provider, context) =>
      provider === 'kiro'
        ? resolveProviderUsagePolicy(
            provider,
            { disabledTuiAgents: [], claudeManagedAccounts: [], codexManagedAccounts: [] },
            { statusBarItems: visible ? ['kiro'] : [] },
            context
          )
        : 'disabled'
    )
  })

  afterEach(() => {
    service.stop()
    vi.useRealTimers()
  })

  it('keeps Kiro usage on a transient failure only for the same account', async () => {
    vi.mocked(fetchKiroRateLimits)
      .mockResolvedValueOnce({
        provider: 'kiro',
        status: 'ok',
        weekly: null,
        updatedAt: START_MS,
        error: null,
        session: null,
        monthly: { usedPercent: 34, windowMinutes: 43_200, resetsAt: null, resetDescription: null },
        usageMetadata: { source: 'oauth', authProvenance: 'account-a' }
      })
      .mockResolvedValueOnce(kiroFailure('account-a'))
      .mockResolvedValueOnce(kiroFailure('account-b'))

    visible = false
    service.reconcileProviderUsage()
    expect((await service.refresh()).kiro?.status).toBe('unavailable')
    visible = true
    service.reconcileProviderUsage()
    expect((await service.refresh()).kiro?.monthly?.usedPercent).toBe(34)
    expect((await service.refresh()).kiro).toMatchObject({
      status: 'error',
      monthly: { usedPercent: 34 }
    })
    expect((await service.refresh()).kiro?.monthly ?? null).toBeNull()
  })

  it('keeps an overage-only balance through a transient failure until its reset', async () => {
    const resetsAt = START_MS + 60_000
    vi.mocked(fetchKiroRateLimits)
      .mockResolvedValueOnce({
        provider: 'kiro',
        status: 'ok',
        weekly: null,
        updatedAt: START_MS,
        error: null,
        session: null,
        usageMetadata: { source: 'oauth', authProvenance: 'account-a' },
        monthly: null,
        extraUsage: {
          unit: 'credits',
          balance: 900,
          enabled: true,
          unlimited: false,
          disabledReason: null,
          resetsAt
        }
      })
      .mockResolvedValueOnce(kiroFailure('account-a'))
      .mockResolvedValueOnce(kiroFailure('account-a'))

    await service.refresh()
    expect((await service.refresh()).kiro).toMatchObject({
      status: 'error',
      monthly: null,
      extraUsage: { balance: 900 }
    })

    vi.setSystemTime(resetsAt)
    expect((await service.refresh()).kiro?.extraUsage ?? null).toBeNull()
  })
})
