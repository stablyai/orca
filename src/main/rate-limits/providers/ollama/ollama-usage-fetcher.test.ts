import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { setMainHttpClient, type MainHttpFetchInit } from '../../../network/http-client'
import { fetchOllamaCloudRateLimits } from './ollama-usage-fetcher'

const proxySettings: NetworkProxySettings = {
  httpProxyUrl: 'http://127.0.0.1:3128',
  httpProxyBypassRules: ''
}

const balancePayload = {
  included: {
    balance_usd: 8,
    allowance_usd: 10,
    period: { from: '2026-12-01T00:00:00Z', until: '2027-01-01T00:00:00Z' }
  },
  purchased: { balance_usd: 0 }
}

const usagePayload = { totals: { request_count: 2, usage_usd: 2 } }

function mockResponse(status: number, payload: unknown) {
  const response = new Response('{}', { status })
  const body = response.body
  if (!body) {
    throw new Error('Mock response has no body')
  }
  const cancel = vi.spyOn(body, 'cancel').mockResolvedValue(undefined)
  const json = vi.spyOn(response, 'json')
  json.mockImplementation(async () => {
    if (payload instanceof Error) {
      throw payload
    }
    return payload
  })
  return { response, cancel, json }
}

describe('fetchOllamaCloudRateLimits', () => {
  afterEach(() => setMainHttpClient(null))

  it('routes both requests through the configured proxy on the shared HTTP client', async () => {
    const balance = mockResponse(200, balancePayload)
    const usage = mockResponse(200, usagePayload)
    const directFetch = vi.fn(async (_url: string, _init?: MainHttpFetchInit) => balance.response)
    const proxiedFetch = vi.fn(async (_proxy: NetworkProxySettings, url: string) =>
      url.endsWith('/api/balance') ? balance.response : usage.response
    )
    setMainHttpClient({
      fetch: directFetch,
      fetchThroughProxy: proxiedFetch,
      proxySession: () => null
    })

    const result = await fetchOllamaCloudRateLimits({
      apiKey: 'ollama-key',
      networkProxySettings: proxySettings
    })

    expect(result.status).toBe('ok')
    expect(proxiedFetch).toHaveBeenCalledTimes(2)
    expect(proxiedFetch).toHaveBeenCalledWith(
      proxySettings,
      expect.stringContaining('/api/balance'),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(directFetch).not.toHaveBeenCalled()
  })

  it('cancels both response bodies when either request returns an HTTP error', async () => {
    const balance = mockResponse(200, balancePayload)
    const usage = mockResponse(502, {})
    setMainHttpClient({
      fetch: vi.fn(async (_url: string, _init?: MainHttpFetchInit) => balance.response),
      fetchThroughProxy: vi.fn(async (_proxy: NetworkProxySettings, url: string) =>
        url.endsWith('/api/balance') ? balance.response : usage.response
      ),
      proxySession: () => null
    })

    const result = await fetchOllamaCloudRateLimits({
      apiKey: 'ollama-key',
      networkProxySettings: proxySettings
    })

    expect(result.status).toBe('error')
    expect(balance.cancel).toHaveBeenCalledOnce()
    expect(usage.cancel).toHaveBeenCalledOnce()
  })

  it('cancels a successful sibling response when the other request rejects', async () => {
    const balance = mockResponse(200, balancePayload)
    setMainHttpClient({
      fetch: vi.fn(async (_url: string, _init?: MainHttpFetchInit) => balance.response),
      fetchThroughProxy: vi.fn(async (_proxy: NetworkProxySettings, url: string) => {
        if (url.endsWith('/api/balance')) {
          return balance.response
        }
        throw new Error('proxy request failed')
      }),
      proxySession: () => null
    })

    const result = await fetchOllamaCloudRateLimits({
      apiKey: 'ollama-key',
      networkProxySettings: proxySettings
    })

    expect(result.status).toBe('error')
    expect(balance.cancel).toHaveBeenCalledOnce()
  })

  it('cancels the unread sibling body when a JSON read fails', async () => {
    const balance = mockResponse(200, new Error('invalid JSON'))
    const usage = mockResponse(200, usagePayload)
    setMainHttpClient({
      fetch: vi.fn(async (_url: string, _init?: MainHttpFetchInit) => balance.response),
      fetchThroughProxy: vi.fn(async (_proxy: NetworkProxySettings, url: string) =>
        url.endsWith('/api/balance') ? balance.response : usage.response
      ),
      proxySession: () => null
    })

    const result = await fetchOllamaCloudRateLimits({
      apiKey: 'ollama-key',
      networkProxySettings: proxySettings
    })

    expect(result.status).toBe('error')
    expect(balance.json).toHaveBeenCalledOnce()
    expect(usage.json).toHaveBeenCalledOnce()
    expect(balance.cancel).toHaveBeenCalledOnce()
    expect(usage.cancel).toHaveBeenCalledOnce()
  })
})
