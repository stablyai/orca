import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { applyStalePolicy } from './service-result-policy'

const start = Date.parse('2026-12-28T12:00:00Z')
const okAt = (usedPercent: number, updatedAt: number): ProviderRateLimits => ({
  provider: 'claude',
  session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt,
  error: null,
  status: 'ok'
})

const rateLimitedAt = (retryAtMs: number): ProviderRateLimits => ({
  provider: 'claude',
  session: null,
  weekly: null,
  updatedAt: Date.now(),
  error: 'Claude usage is rate limited right now.',
  status: 'error',
  usageMetadata: { failureKind: 'rate-limited', retryAtMs }
})

describe('applyStalePolicy with a rate-limited Claude failure', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: start })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps unreset windows across repeated 429s beyond the long stale threshold', () => {
    const previous = okAt(55, start - 26 * 60 * 60 * 1000)
    previous.weekly = {
      usedPercent: 71,
      windowMinutes: 10_080,
      resetsAt: start + 120_000,
      resetDescription: null
    }
    const merged = applyStalePolicy(rateLimitedAt(start + 300_000), previous)
    expect(merged.status).toBe('error')
    expect(merged.session?.usedPercent).toBe(55)
    expect(merged.weekly?.usedPercent).toBe(71)
    expect(merged.usageMetadata?.failureKind).toBe('rate-limited')
    expect(merged.usageMetadata?.retryAtMs).toBe(start + 300_000)
    vi.setSystemTime(start + 300_000)
    const next = applyStalePolicy(rateLimitedAt(start + 900_000), merged)
    expect(next.session?.usedPercent).toBe(55)
    expect(next.weekly).toBeNull()
    expect(next.updatedAt).toBe(previous.updatedAt)
    expect(next.usageMetadata?.retryAtMs).toBe(start + 900_000)
  })

  it('still keeps windows for a recent previous reading', () => {
    const previous = okAt(55, start - 5 * 60 * 1000)
    const merged = applyStalePolicy(rateLimitedAt(start + 300_000), previous)
    expect(merged.session?.usedPercent).toBe(55)
  })

  it('still replaces windows once they are past the stale threshold for generic errors', () => {
    const previous = okAt(55, start - 45 * 60 * 1000)
    const fresh: ProviderRateLimits = {
      ...rateLimitedAt(start + 300_000),
      usageMetadata: { failureKind: 'server' }
    }
    const merged = applyStalePolicy(fresh, previous)
    expect(merged.session).toBeNull()
    expect(merged.status).toBe('error')
  })

  it('keeps a stale retry deadline while preserving last-known windows', () => {
    const previous = okAt(55, start - 30 * 60 * 60 * 1000)
    const merged = applyStalePolicy(rateLimitedAt(start - 400_000), previous)
    expect(merged.session?.usedPercent).toBe(55)
    expect(merged.usageMetadata?.retryAtMs).toBe(start - 400_000)
  })

  it('adopts a fresher error reading for another login', () => {
    const previous = okAt(55, start - 26 * 60 * 60 * 1000)
    const fresh = rateLimitedAt(start + 300_000)
    fresh.usageMetadata = {
      ...fresh.usageMetadata,
      attemptedAccount: { accountId: 'current', runtime: 'host', wslDistro: null }
    }
    const merged = applyStalePolicy(fresh, {
      ...previous,
      usageMetadata: {
        readingAccount: { accountId: 'other', runtime: 'host', wslDistro: null }
      }
    })
    expect(merged.session).toBeNull()
    expect(merged).toBe(fresh)
  })
})
