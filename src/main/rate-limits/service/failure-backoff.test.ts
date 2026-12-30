import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isRetryAfterActive, shouldSkipAutomatedFetch } from './failure-backoff'

function makeRateLimits(
  provider: ProviderRateLimits['provider'],
  retryAtMs?: number
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: `${provider} usage is rate limited right now`,
    status: 'error',
    ...(retryAtMs !== undefined
      ? {
          usageMetadata: {
            failureKind: 'rate-limited',
            retryAtMs
          }
        }
      : {})
  }
}

describe('shouldSkipAutomatedFetch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('skips automated cursor polls while Retry-After is active', () => {
    const activeLimits = makeRateLimits('cursor', Date.now() + 60_000)

    expect(isRetryAfterActive(activeLimits)).toBe(true)
    expect(shouldSkipAutomatedFetch('cursor', activeLimits)).toBe(true)
  })

  it('allows automated cursor polls once Retry-After has expired or is absent', () => {
    expect(shouldSkipAutomatedFetch('cursor', makeRateLimits('cursor', Date.now()))).toBe(false)
    expect(shouldSkipAutomatedFetch('cursor', makeRateLimits('cursor', Date.now() - 1_000))).toBe(
      false
    )
    expect(shouldSkipAutomatedFetch('cursor', makeRateLimits('cursor'))).toBe(false)
    expect(shouldSkipAutomatedFetch('cursor', null)).toBe(false)
  })

  it('preserves existing provider gating behavior', () => {
    const activeAt = Date.now() + 60_000

    expect(shouldSkipAutomatedFetch('claude', makeRateLimits('claude', activeAt))).toBe(true)
    expect(shouldSkipAutomatedFetch('antigravity', makeRateLimits('antigravity', activeAt))).toBe(
      true
    )
    expect(shouldSkipAutomatedFetch('mistral-vibe', makeRateLimits('mistral-vibe', activeAt))).toBe(
      true
    )
    expect(shouldSkipAutomatedFetch('gemini', makeRateLimits('gemini', activeAt))).toBe(false)
    expect(shouldSkipAutomatedFetch('zcode', makeRateLimits('zcode', activeAt))).toBe(false)
  })
})
