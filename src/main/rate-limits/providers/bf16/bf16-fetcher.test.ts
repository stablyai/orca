import { afterEach, describe, expect, it, vi } from 'vitest'
import * as httpClient from '../../../network/http-client'
import {
  BF16_ACCOUNT_URL,
  bf16AuthProvenance,
  fetchBf16Usage,
  parseBf16AccountPayload
} from './bf16-fetcher'

describe('parseBf16AccountPayload', () => {
  it('parses a live /v1/me account payload with balance, tier, and concurrency', () => {
    const parsed = parseBf16AccountPayload({
      object: 'account',
      balance: { available_usd: 24.5, reserved_usd: 0.15 },
      tier: {
        id: 'L1',
        name: 'Tier L1',
        max_concurrent_requests: 10,
        max_input_tokens: 1_048_576,
        requests_per_minute: 60
      },
      concurrency: { limit: 10, in_use: 2 }
    })

    expect(parsed).toEqual({
      prepaidBalance: {
        available: true,
        entries: [
          {
            currencyCode: 'USD',
            total: 24.5,
            granted: 0,
            toppedUp: 24.5,
            reserved: 0.15
          }
        ],
        concurrency: { inUse: 2, limit: 10 }
      },
      planType: 'Tier L1'
    })
  })

  it('marks zero available balance as unavailable and handles absent optional tier/concurrency', () => {
    const parsed = parseBf16AccountPayload({
      object: 'account',
      balance: { available_usd: 0 }
    })

    expect(parsed).toEqual({
      prepaidBalance: {
        available: false,
        entries: [{ currencyCode: 'USD', total: 0, granted: 0, toppedUp: 0, reserved: 0 }]
      },
      planType: null
    })
  })

  it('rejects wrong object kinds, negative balances, and non-finite numbers', () => {
    expect(parseBf16AccountPayload({ object: 'list', balance: { available_usd: 10 } })).toBeNull()
    expect(
      parseBf16AccountPayload({ object: 'account', balance: { available_usd: -0.01 } })
    ).toBeNull()
    expect(
      parseBf16AccountPayload({ object: 'account', balance: { available_usd: Number.NaN } })
    ).toBeNull()
    expect(
      parseBf16AccountPayload({
        object: 'account',
        balance: { available_usd: 10 },
        concurrency: { limit: 0, in_use: 0 }
      })
    ).toBeNull()
  })
})

const FIXED_NOW_MS = Date.parse('2026-12-25T00:00:00Z')

describe('fetchBf16Usage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('returns unavailable with missing-credentials and unverified provenance without calling fetch', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    const result = await fetchBf16Usage(null, null)
    expect(result.status).toBe('unavailable')
    expect(result.usageMetadata?.failureKind).toBe('missing-credentials')
    expect(result.usageMetadata?.authProvenance).toBe('unverified')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('sends Bearer auth with redirect error, maps 401/403 and 429 Retry-After, and isolates authProvenance across keys', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    mockFetch.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
    const authError = await fetchBf16Usage('bf16-secret-key-a', 'saved')
    expect(authError.status).toBe('error')
    expect(authError.usageMetadata?.failureKind).toBe('stale-token')
    expect(authError.usageMetadata?.credentialSource).toBe('api-key')
    expect(authError.usageMetadata?.authProvenance).toBe(
      bf16AuthProvenance('bf16-secret-key-a', 'saved')
    )
    expect(authError.usageMetadata?.authProvenance).not.toContain('bf16-secret-key-a')
    expect(mockFetch).toHaveBeenCalledWith(
      BF16_ACCOUNT_URL,
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        headers: expect.objectContaining({
          Authorization: 'Bearer bf16-secret-key-a',
          Accept: 'application/json'
        })
      })
    )

    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    mockFetch.mockResolvedValueOnce(
      new Response('too many requests', { status: 429, headers: { 'retry-after': '90' } })
    )
    const rateLimited = await fetchBf16Usage('bf16-secret-key-b', 'env')
    expect(rateLimited.status).toBe('error')
    expect(rateLimited.usageMetadata?.failureKind).toBe('rate-limited')
    expect(rateLimited.usageMetadata?.credentialSource).toBe('env')
    expect(rateLimited.usageMetadata?.retryAtMs).toBe(FIXED_NOW_MS + 90_000)
    expect(rateLimited.usageMetadata?.authProvenance).not.toBe(
      authError.usageMetadata?.authProvenance
    )
  })

  it('honors AbortSignal cancellation before fetch and after reading body', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    const preAborted = new AbortController()
    preAborted.abort()
    const beforeResult = await fetchBf16Usage('bf16-key', 'saved', preAborted.signal)
    expect(beforeResult.status).toBe('error')
    expect(beforeResult.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(mockFetch).not.toHaveBeenCalled()

    const midController = new AbortController()
    mockFetch.mockImplementationOnce(async () => {
      midController.abort()
      return new Response(
        JSON.stringify({
          object: 'account',
          balance: { available_usd: 12, reserved_usd: 0 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    const midResult = await fetchBf16Usage('bf16-key', 'saved', midController.signal)
    expect(midResult.status).toBe('error')
    expect(midResult.usageMetadata?.failureKind).toBe('usage-unavailable')
  })

  it('parses a valid 200 /v1/me response and rejects malformed payloads', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          object: 'account',
          balance: { available_usd: 18.25, reserved_usd: 0.5 },
          tier: { id: 'L2', name: 'Tier L2' },
          concurrency: { limit: 25, in_use: 3 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    const ok = await fetchBf16Usage('bf16-good', 'saved')
    expect(ok.status).toBe('ok')
    expect(ok.planType).toBe('Tier L2')
    expect(ok.prepaidBalance).toEqual({
      available: true,
      entries: [{ currencyCode: 'USD', total: 18.25, granted: 0, toppedUp: 18.25, reserved: 0.5 }],
      concurrency: { inUse: 3, limit: 25 }
    })

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ unexpected: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    const malformed = await fetchBf16Usage('bf16-good', 'saved')
    expect(malformed.status).toBe('error')
    expect(malformed.usageMetadata?.failureKind).toBe('parse')
  })
})
