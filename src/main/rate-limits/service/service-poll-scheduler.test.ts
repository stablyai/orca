import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isNonRetryableScheduledFailure } from './service-claude-freshness'
import { planActiveWindowRefresh } from './service-poll-scheduler'
import type { ActiveRateLimitProvider } from './service-types'

const NOW = 1_800_000_000_000

function delegatedError(provider: ActiveRateLimitProvider): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 60_000,
    error: `${provider} session expired`,
    status: 'error',
    usageMetadata: { failureKind: 'delegated-refresh-required' }
  }
}

function planFor(provider: ActiveRateLimitProvider, limits: ProviderRateLimits) {
  return planActiveWindowRefresh({
    now: NOW,
    activeProviders: [{ provider, limits }],
    codexGateIsRecent: () => false,
    isAntigravityLaneBusy: false,
    shouldSkipAutomatedFetch: () => false,
    providerCheckedAt: () => NOW - 60_000,
    isRetryAfterActive: () => false,
    failureRetryDue: () => true
  })
}

describe('delegated-refresh-required retry scheduling', () => {
  it('skips active-window retries for kimi and mistral-vibe', () => {
    expect(planFor('kimi', delegatedError('kimi'))).toEqual({ kind: 'none' })
    expect(planFor('mistral-vibe', delegatedError('mistral-vibe'))).toEqual({ kind: 'none' })
  })

  it('keeps retrying grok and claude on delegated-refresh-required', () => {
    expect(planFor('grok', delegatedError('grok'))).toEqual({
      kind: 'providers',
      providers: ['grok']
    })
    expect(planFor('claude', delegatedError('claude'))).toEqual({
      kind: 'providers',
      providers: ['claude']
    })
  })

  it('still retries mistral-vibe for non-delegated errors', () => {
    const serverError: ProviderRateLimits = {
      ...delegatedError('mistral-vibe'),
      usageMetadata: { failureKind: 'server' }
    }
    expect(planFor('mistral-vibe', serverError)).toEqual({ kind: 'full' })
  })

  it('treats delegated-refresh-required as non-retryable only for kimi and mistral-vibe', () => {
    expect(isNonRetryableScheduledFailure('kimi', delegatedError('kimi'))).toBe(true)
    expect(isNonRetryableScheduledFailure('mistral-vibe', delegatedError('mistral-vibe'))).toBe(
      true
    )
    expect(isNonRetryableScheduledFailure('grok', delegatedError('grok'))).toBe(false)
    expect(isNonRetryableScheduledFailure('claude', delegatedError('claude'))).toBe(false)
  })
})
