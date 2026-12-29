import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { applyStalePolicy } from './service-result-policy'

const HOUR_MS = 60 * 60 * 1000

function okSnapshot(
  provider: ProviderRateLimits['provider'],
  updatedAt: number,
  authProvenance = 'oauth:acct-1'
): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent: 35, resetsAt: new Date(Date.now() + 3 * HOUR_MS).toISOString() },
    weekly: null,
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: { authProvenance, source: 'oauth' }
  }
}

function delegatedRefreshError(
  provider: ProviderRateLimits['provider'],
  updatedAt: number,
  authProvenance = 'oauth:acct-1'
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt,
    error: 'Run CLI to refresh',
    status: 'error',
    usageMetadata: {
      authProvenance,
      source: 'oauth',
      failureKind: 'delegated-refresh-required'
    }
  }
}

describe('applyStalePolicy delegated CLI refresh retention', () => {
  it.each(['kimi', 'grok', 'mistral-vibe'] as const)(
    'keeps last reading for %s across delegated-refresh-required beyond 30m within 24h',
    (provider) => {
      const now = Date.now()
      const previous = okSnapshot(provider, now - 2 * HOUR_MS)
      const fresh = delegatedRefreshError(provider, now)

      const merged = applyStalePolicy(fresh, previous)

      expect(merged.status).toBe('error')
      expect(merged.session?.usedPercent).toBe(35)
      expect(merged.usageMetadata?.failureKind).toBe('delegated-refresh-required')
    }
  )

  it.each(['grok', 'mistral-vibe'] as const)(
    'drops stale reading for %s once delegated-refresh-required exceeds 24h',
    (provider) => {
      const now = Date.now()
      const previous = okSnapshot(provider, now - 25 * HOUR_MS)
      const fresh = delegatedRefreshError(provider, now)

      const merged = applyStalePolicy(fresh, previous)

      expect(merged.status).toBe('error')
      expect(merged.session).toBeNull()
    }
  )

  it.each(['grok', 'mistral-vibe'] as const)(
    'drops previous reading for %s when authProvenance changes',
    (provider) => {
      const now = Date.now()
      const previous = okSnapshot(provider, now - 2 * HOUR_MS, 'oauth:acct-1')
      const fresh = delegatedRefreshError(provider, now, 'oauth:acct-2')

      const merged = applyStalePolicy(fresh, previous)

      expect(merged.session).toBeNull()
    }
  )

  it('keeps the 30m threshold for Claude delegated-refresh-required', () => {
    const now = Date.now()
    const previous = okSnapshot('claude', now - 2 * HOUR_MS)
    const fresh = delegatedRefreshError('claude', now)

    const merged = applyStalePolicy(fresh, previous)

    expect(merged.session).toBeNull()
  })
})
