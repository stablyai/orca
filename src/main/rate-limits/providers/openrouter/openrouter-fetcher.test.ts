import { afterEach, describe, expect, it, vi } from 'vitest'
import * as httpClient from '../../../network/http-client'
import {
  buildOpenRouterUsageReading,
  fetchOpenRouterUsage,
  OPENROUTER_CREDITS_URL,
  OPENROUTER_KEY_URL,
  parseOpenRouterCreditsPayload,
  parseOpenRouterKeyPayload
} from './openrouter-fetcher'

describe('OpenRouter payload parsers', () => {
  it('parses /api/v1/credits remaining USD (including negative balances) and rejects malformed payloads', () => {
    expect(
      parseOpenRouterCreditsPayload({
        data: { total_credits: 25.5, total_usage: 10.25 }
      })
    ).toEqual({
      totalCredits: 25.5,
      totalUsage: 10.25,
      remaining: 15.25
    })
    expect(
      parseOpenRouterCreditsPayload({
        data: { total_credits: 5, total_usage: 5.5 }
      })
    ).toEqual({
      totalCredits: 5,
      totalUsage: 5.5,
      remaining: -0.5
    })

    expect(parseOpenRouterCreditsPayload({ data: { total_credits: '25' } })).toBeNull()
    expect(parseOpenRouterCreditsPayload({ unexpected: true })).toBeNull()
  })

  it('prefers effective_budget over raw key limit and tolerates partial effective_budget or rejects empty data', () => {
    const parsed = parseOpenRouterKeyPayload({
      data: {
        limit: 50,
        limit_remaining: 40,
        usage: 10,
        is_free_tier: false,
        effective_budget: {
          limit_usd: 20,
          remaining_usd: 5,
          spend_usd: 15,
          resets_at: '2026-12-10T00:00:00Z'
        }
      }
    })
    expect(parsed).toEqual({
      limit: 20,
      limitRemaining: 5,
      usage: 15,
      isFreeTier: false,
      resetsAt: Date.parse('2026-12-10T00:00:00Z')
    })

    // Partial/null effective_budget falls back cleanly to raw key limit fields instead of failing parse.
    expect(
      parseOpenRouterKeyPayload({
        data: {
          limit: 12,
          usage: 4.5,
          is_free_tier: false,
          effective_budget: { limit_usd: null }
        }
      })
    ).toEqual({
      limit: 12,
      limitRemaining: 7.5,
      usage: 4.5,
      isFreeTier: false,
      resetsAt: null
    })

    expect(parseOpenRouterKeyPayload({ data: {} })).toBeNull()
  })

  it('keeps prepaid balance separate from key budget and preserves negative balances', () => {
    const both = buildOpenRouterUsageReading(
      { totalCredits: 30, totalUsage: 12.5, remaining: 17.5 },
      { limit: 20, limitRemaining: 5, usage: 15, isFreeTier: false, resetsAt: null }
    )
    expect(both).toEqual({
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'USD', total: 17.5, granted: 0, toppedUp: 17.5 }]
      },
      extraUsage: {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'currency',
        balance: 5,
        currencyCode: 'USD',
        spent: 15,
        spendLimit: 20,
        spentPercent: 75
      }
    })

    const budgetOnly = buildOpenRouterUsageReading(null, {
      limit: 25,
      limitRemaining: 18.75,
      usage: 6.25,
      isFreeTier: false,
      resetsAt: null
    })
    expect(budgetOnly?.prepaidBalance).toBeNull()
    expect(budgetOnly?.extraUsage).toMatchObject({ spendLimit: 25, spent: 6.25, balance: 18.75 })

    const negative = buildOpenRouterUsageReading(
      { totalCredits: 5, totalUsage: 5.5, remaining: -0.5 },
      null
    )
    expect(negative?.prepaidBalance).toEqual({
      available: false,
      entries: [{ currencyCode: 'USD', total: -0.5, granted: 0, toppedUp: 0 }]
    })
  })
})

const FIXED_NOW_MS = Date.parse('2026-12-08T12:00:00Z')

describe('fetchOpenRouterUsage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('returns unavailable with missing-credentials when no key is provided', async () => {
    const result = await fetchOpenRouterUsage(null, null)
    expect(result.status).toBe('unavailable')
    expect(result.usageMetadata?.failureKind).toBe('missing-credentials')
  })

  it('falls back to /api/v1/key budget only when /api/v1/credits returns 403, without fabricating account balance', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('forbidden', { status: 403 })
      }
      if (url === OPENROUTER_KEY_URL) {
        return new Response(
          JSON.stringify({
            data: { limit: 25, limit_remaining: 18.75, usage: 6.25, is_free_tier: false }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await fetchOpenRouterUsage('sk-or-v1-scoped', 'saved')
    expect(result.status).toBe('ok')
    expect(result.prepaidBalance).toBeNull()
    expect(result.extraUsage).toMatchObject({
      unit: 'currency',
      balance: 18.75,
      spendLimit: 25,
      spent: 6.25,
      spentPercent: 25
    })
  })

  it('returns missing-scope unavailable when /credits is 403 and /key has no spend limit', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('forbidden', { status: 403 })
      }
      return new Response(
        JSON.stringify({ data: { limit: null, limit_remaining: null, is_free_tier: false } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const result = await fetchOpenRouterUsage('sk-or-v1-unlimited-scoped', 'saved')
    expect(result.status).toBe('unavailable')
    expect(result.usageMetadata?.failureKind).toBe('missing-scope')
  })

  it('preserves non-403 /credits failures (e.g. 429 or 503) even when /key returns 200', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '90' } })
      }
      return new Response(
        JSON.stringify({ data: { limit: null, limit_remaining: null, is_free_tier: false } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const rateLimited = await fetchOpenRouterUsage('sk-or-v1-env', 'env')
    expect(rateLimited.status).toBe('error')
    expect(rateLimited.usageMetadata?.failureKind).toBe('rate-limited')
    expect(rateLimited.usageMetadata?.credentialSource).toBe('env')
    expect(rateLimited.usageMetadata?.retryAtMs).toBe(FIXED_NOW_MS + 90_000)

    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('bad gateway', { status: 503 })
      }
      return new Response(
        JSON.stringify({ data: { limit: 10, limit_remaining: 8, is_free_tier: false } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const serverError = await fetchOpenRouterUsage('sk-or-v1-saved', 'saved')
    expect(serverError.status).toBe('error')
    expect(serverError.usageMetadata?.failureKind).toBe('server')
  })

  it('maps 401 from either endpoint independently to stale-token and keeps longest Retry-After', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    // 401 on /credits while /key succeeds
    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('unauthorized', { status: 401 })
      }
      return new Response(
        JSON.stringify({ data: { limit: 20, limit_remaining: 15, is_free_tier: false } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    const creditsAuthError = await fetchOpenRouterUsage('sk-or-v1-bad-credits', 'saved')
    expect(creditsAuthError.status).toBe('error')
    expect(creditsAuthError.usageMetadata?.failureKind).toBe('stale-token')
    expect(creditsAuthError.usageMetadata?.credentialSource).toBe('api-key')

    // 401 on /key while /credits succeeds
    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_KEY_URL) {
        return new Response('unauthorized', { status: 401 })
      }
      return new Response(JSON.stringify({ data: { total_credits: 10, total_usage: 2 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    const keyAuthError = await fetchOpenRouterUsage('sk-or-v1-bad-key', 'saved')
    expect(keyAuthError.status).toBe('error')
    expect(keyAuthError.usageMetadata?.failureKind).toBe('stale-token')

    // Both 429: retain the longer Retry-After across endpoints
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '30' } })
      }
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '3600' } })
    })
    const longerRetry = await fetchOpenRouterUsage('sk-or-v1-rl', 'saved')
    expect(longerRetry.status).toBe('error')
    expect(longerRetry.usageMetadata?.failureKind).toBe('rate-limited')
    expect(longerRetry.usageMetadata?.retryAtMs).toBe(FIXED_NOW_MS + 3_600_000)

    // Malformed effective_budget with no other key fields does not masquerade as missing-scope
    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === OPENROUTER_CREDITS_URL) {
        return new Response('forbidden', { status: 403 })
      }
      return new Response(JSON.stringify({ data: { effective_budget: { limit_usd: null } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    const malformedBudget = await fetchOpenRouterUsage('sk-or-v1-bad-budget', 'saved')
    expect(malformedBudget.status).toBe('error')
    expect(malformedBudget.usageMetadata?.failureKind).toBe('parse')
  })
})
