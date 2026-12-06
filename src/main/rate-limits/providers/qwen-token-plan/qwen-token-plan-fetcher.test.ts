import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import * as httpClient from '../../../network/http-client'
import { isAllowedQwenTokenPlanUrl } from './qwen-token-plan-endpoints'
import { fetchQwenTokenPlanUsage } from './qwen-token-plan-fetcher'

const COOKIE = 'login_aliyunid_csrf=csrf1; cna=anon1; secret_session=SECRET_COOKIE_VALUE'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
}

function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => handler(url, init))
  vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
    fetch,
    proxySession: () => null
  })
  return fetch
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isAllowedQwenTokenPlanUrl', () => {
  it('accepts only the two console hosts over https on 443', () => {
    expect(isAllowedQwenTokenPlanUrl('https://home.qwencloud.com/a', 'intl')).toBe(true)
    expect(isAllowedQwenTokenPlanUrl('https://cs-data.qwencloud.com:443/b', 'intl')).toBe(true)
    expect(isAllowedQwenTokenPlanUrl('http://home.qwencloud.com/a', 'intl')).toBe(false)
    expect(isAllowedQwenTokenPlanUrl('https://home.qwencloud.com:8443/a', 'intl')).toBe(false)
    expect(isAllowedQwenTokenPlanUrl('https://evil.qwencloud.com/a', 'intl')).toBe(false)
    expect(isAllowedQwenTokenPlanUrl('https://home.qwencloud.com.evil.test/a', 'intl')).toBe(false)
  })
})

describe('fetchQwenTokenPlanUsage', () => {
  it('reads the sec token, calls the gateway with the cookie and maps the monthly window', async () => {
    const fetch = mockFetch((url, init) => {
      if (url === 'https://home.qwencloud.com/tool/user/info.json') {
        return jsonResponse({ data: { secToken: 'tok1' } })
      }
      const params = new URLSearchParams(String(init.body))
      const api = z.object({ Api: z.string() }).parse(JSON.parse(params.get('params') ?? '{}')).Api
      return jsonResponse({
        data: {
          DataV2: {
            data: api.endsWith('/usage')
              ? {
                  code: 'SUCCESS',
                  data: {
                    per1MonthPercentage: 0.5,
                    per1MonthUsedCredits: 50,
                    per1MonthTotalCredits: 100,
                    per1MonthResetTime: 1_800_000_000_000
                  }
                }
              : { code: 'SUCCESS', data: { specCode: 'solo' } }
          }
        }
      })
    })

    const result = await fetchQwenTokenPlanUsage(COOKIE, 'intl')

    expect(result).toMatchObject({
      provider: 'qwen-token-plan',
      status: 'ok',
      planType: 'solo',
      creditUsage: { used: 50, total: 100 },
      monthly: { usedPercent: 50, windowMinutes: 43_200, resetsAt: 1_800_000_000_000 }
    })
    const gatewayCall = fetch.mock.calls[1]
    expect(gatewayCall?.[0]).toContain('https://cs-data.qwencloud.com/data/api.json?')
    const init = gatewayCall?.[1]
    expect(init).toMatchObject({
      redirect: 'error',
      method: 'POST',
      headers: { Cookie: COOKIE, 'x-csrf-token': 'csrf1' }
    })
    expect(new URLSearchParams(String(init?.body)).get('sec_token')).toBe('tok1')
    expect(JSON.stringify(result)).not.toContain('SECRET_COOKIE_VALUE')
  })

  it('reports a refused redirect as a signed-out session without leaking the cookie', async () => {
    mockFetch(() => {
      throw new TypeError('fetch failed: unexpected redirect')
    })

    const result = await fetchQwenTokenPlanUsage(COOKIE, 'intl')

    expect(result).toMatchObject({ status: 'error', usageMetadata: { failureKind: 'stale-token' } })
    expect(result.error).toContain('home.qwencloud.com')
    expect(JSON.stringify(result)).not.toContain('SECRET_COOKIE_VALUE')
  })

  it('reads the Node refused-redirect shape from the error cause', async () => {
    mockFetch(() => {
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') })
    })

    expect(await fetchQwenTokenPlanUsage(COOKIE, 'intl')).toMatchObject({
      status: 'error',
      usageMetadata: { failureKind: 'stale-token' }
    })
  })

  it('treats a console page without a sec token as signed out', async () => {
    mockFetch(() => new Response('<html>login</html>', { status: 200 }))

    expect(await fetchQwenTokenPlanUsage(COOKIE, 'intl')).toMatchObject({
      status: 'error',
      usageMetadata: { failureKind: 'stale-token' }
    })
  })

  it('is unavailable without a cookie and never calls the network', async () => {
    const fetch = mockFetch(() => jsonResponse({}))

    expect(await fetchQwenTokenPlanUsage(null, 'intl')).toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials' }
    })
    expect(fetch).not.toHaveBeenCalled()
  })
})
