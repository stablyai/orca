import { afterEach, describe, expect, it, vi } from 'vitest'
import * as httpClient from '../../../network/http-client'
import { fetchDeepSeekUsage, parseDeepSeekBalancePayload } from './deepseek-fetcher'

describe('parseDeepSeekBalancePayload', () => {
  it('normalizes multi-currency payloads in deterministic USD-then-CNY order', () => {
    const parsed = parseDeepSeekBalancePayload({
      is_available: true,
      balance_infos: [
        {
          currency: 'cny',
          total_balance: '12.50',
          granted_balance: '2.50',
          topped_up_balance: '10.00'
        },
        {
          currency: 'usd',
          total_balance: '4.20',
          granted_balance: '0.00',
          topped_up_balance: '4.20'
        }
      ]
    })

    expect(parsed).toEqual({
      available: true,
      entries: [
        { currencyCode: 'USD', total: 4.2, granted: 0, toppedUp: 4.2 },
        { currencyCode: 'CNY', total: 12.5, granted: 2.5, toppedUp: 10 }
      ]
    })
  })

  it('rejects duplicate currencies, non-numeric amounts, and available payloads with no entries', () => {
    expect(
      parseDeepSeekBalancePayload({
        is_available: true,
        balance_infos: [
          { currency: 'USD', total_balance: '1', granted_balance: '0', topped_up_balance: '1' },
          { currency: 'usd', total_balance: '2', granted_balance: '0', topped_up_balance: '2' }
        ]
      })
    ).toBeNull()

    expect(
      parseDeepSeekBalancePayload({
        is_available: true,
        balance_infos: [
          { currency: 'USD', total_balance: 'NaN', granted_balance: '0', topped_up_balance: '0' }
        ]
      })
    ).toBeNull()

    expect(parseDeepSeekBalancePayload({ is_available: true, balance_infos: [] })).toBeNull()
    expect(parseDeepSeekBalancePayload({ is_available: false, balance_infos: [] })).toEqual({
      available: false,
      entries: []
    })
  })
})

const FIXED_NOW_MS = Date.parse('2026-12-03T12:00:00Z')

describe('fetchDeepSeekUsage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('returns unavailable with missing-credentials when no key is provided', async () => {
    const result = await fetchDeepSeekUsage(null, null)
    expect(result.status).toBe('unavailable')
    expect(result.usageMetadata?.failureKind).toBe('missing-credentials')
  })

  it('maps 401/403 to stale-token and 429 Retry-After to rate-limited with retryAtMs', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    mockFetch.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
    const authError = await fetchDeepSeekUsage('sk-bad', 'saved')
    expect(authError.status).toBe('error')
    expect(authError.usageMetadata?.failureKind).toBe('stale-token')
    expect(authError.usageMetadata?.credentialSource).toBe('api-key')

    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    mockFetch.mockResolvedValueOnce(
      new Response('too many requests', { status: 429, headers: { 'retry-after': '120' } })
    )
    const rateLimited = await fetchDeepSeekUsage('sk-env', 'env')
    expect(rateLimited.status).toBe('error')
    expect(rateLimited.usageMetadata?.failureKind).toBe('rate-limited')
    expect(rateLimited.usageMetadata?.credentialSource).toBe('env')
    expect(rateLimited.usageMetadata?.retryAtMs).toBe(FIXED_NOW_MS + 120_000)
  })

  it('parses a valid 200 balance response and rejects malformed JSON', async () => {
    const mockFetch = vi.fn<typeof fetch>()
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            {
              currency: 'CNY',
              total_balance: '88.88',
              granted_balance: '10.00',
              topped_up_balance: '78.88'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    const ok = await fetchDeepSeekUsage('sk-good', 'saved')
    expect(ok.status).toBe('ok')
    expect(ok.prepaidBalance).toEqual({
      available: true,
      entries: [{ currencyCode: 'CNY', total: 88.88, granted: 10, toppedUp: 78.88 }]
    })

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ unexpected: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    const malformed = await fetchDeepSeekUsage('sk-good', 'saved')
    expect(malformed.status).toBe('error')
    expect(malformed.usageMetadata?.failureKind).toBe('parse')
  })
})
