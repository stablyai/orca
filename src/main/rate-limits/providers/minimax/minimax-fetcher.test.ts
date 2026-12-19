import type { Session } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient, type MainHttpClient } from '../../../network/http-client'
import { fetchMiniMaxRateLimits } from './minimax-fetcher'
import { parseMiniMaxUsageItem } from './minimax-fetcher-data'
import { clearMiniMaxSessionCookieJar } from './minimax-request-context'

const M_PLAN_CN_URL = 'https://www.minimax.cn/backend/account/token_plan/remains_percent'
const LEGACY_CN_URL = 'https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains'
const OVERSEAS_URL = 'https://platform.minimax.io/v1/api/openplatform/coding_plan/remains'

const M_PLAN_CN_PAYLOAD = {
  model_remains: [
    {
      model_name: 'general',
      start_time: 1797651906584,
      end_time: 1797669906584,
      remains_time: 17999997,
      current_interval_total_count: -1,
      current_interval_used_count: -1,
      current_interval_remains_count: -1,
      current_interval_used_percent: '0%',
      current_interval_total_percent: '100%',
      current_interval_status: 1,
      weekly_start_time: 1797522325435,
      weekly_end_time: 1798127125435,
      weekly_remains_time: 475218848,
      current_weekly_total_count: -1,
      current_weekly_used_count: -1,
      current_weekly_remains_count: -1,
      current_weekly_used_percent: '19%',
      current_weekly_total_percent: '100%',
      current_weekly_status: 1
    }
  ],
  base_resp: { status_code: 0, status_msg: 'success' }
}

const LEGACY_PAYLOAD = {
  model_remains: [
    {
      model_name: 'general',
      start_time: 1_700_000_000_000,
      end_time: 1_700_018_000_000,
      current_interval_remaining_percent: 65,
      current_weekly_remaining_percent: 80,
      weekly_remains_time: 86_400_000
    }
  ],
  base_resp: { status_code: 0, status_msg: 'success' }
}

type RecordedRequest = {
  url: string
  referer: string | null
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function installFakeHttpClient(handlers: {
  sessionFetch?: (url: string, init?: RequestInit) => Response | Promise<Response>
  apiKeyFetch?: (url: string, init?: RequestInit) => Response | Promise<Response>
}): {
  sessionRequests: RecordedRequest[]
  apiKeyRequests: RecordedRequest[]
  cookieSetUrls: string[]
  clearedOrigins: string[]
} {
  const sessionRequests: RecordedRequest[] = []
  const apiKeyRequests: RecordedRequest[] = []
  const cookieSetUrls: string[] = []
  const clearedOrigins: string[] = []

  const sessionStub = {
    clearStorageData: async (options: { origin?: string }) => {
      if (options.origin) {
        clearedOrigins.push(options.origin)
      }
    },
    cookies: {
      set: async (details: { url: string }) => {
        cookieSetUrls.push(details.url)
      }
    },
    fetch: async (url: string, init?: RequestInit) => {
      sessionRequests.push({
        url,
        referer: new Headers(init?.headers).get('Referer')
      })
      return handlers.sessionFetch
        ? await handlers.sessionFetch(url, init)
        : makeJsonResponse({}, 500)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise clearStorageData, cookies.set, and fetch on the partition Session.
  const partitionSession = sessionStub as unknown as Session

  const client: MainHttpClient = {
    fetch: async (url, init) => {
      apiKeyRequests.push({
        url,
        referer: new Headers(init?.headers).get('Referer')
      })
      return handlers.apiKeyFetch
        ? await handlers.apiKeyFetch(url, init)
        : makeJsonResponse({}, 500)
    },
    proxySession: () => null,
    partitionSession: () => partitionSession
  }
  setMainHttpClient(client)
  return { sessionRequests, apiKeyRequests, cookieSetUrls, clearedOrigins }
}

afterEach(() => {
  setMainHttpClient(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('parseMiniMaxUsageItem', () => {
  it('parses China M Plan used_percent strings, weekly_end_time, and ignores -1 counts', () => {
    const snapshot = parseMiniMaxUsageItem(M_PLAN_CN_PAYLOAD.model_remains[0])
    expect(snapshot).toEqual({
      modelName: 'general',
      session: {
        usedPercent: 0,
        windowMinutes: 300,
        resetsAt: 1797669906584,
        resetDescription: null
      },
      weekly: {
        usedPercent: 19,
        windowMinutes: 10080,
        resetsAt: 1798127125435,
        resetDescription: null
      }
    })
  })

  it('preserves legacy remaining_percent with weekly_remains_time and scales non-100 totals', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const legacy = parseMiniMaxUsageItem(LEGACY_PAYLOAD.model_remains[0])
    expect(legacy?.session.usedPercent).toBe(35)
    expect(legacy?.weekly).toEqual({
      usedPercent: 20,
      windowMinutes: 10080,
      resetsAt: 1_700_086_400_000,
      resetDescription: null
    })

    const scaled = parseMiniMaxUsageItem({
      model_name: 'general',
      start_time: 1_700_000_000_000,
      end_time: 1_700_018_000_000,
      current_interval_used_percent: '50%',
      current_interval_total_percent: '200%'
    })
    expect(scaled?.session.usedPercent).toBe(25)
    expect(scaled?.weekly).toBeNull()
  })

  it('rejects blank, malformed, negative sentinel, and zero-total percent values', () => {
    const base = {
      model_name: 'general',
      start_time: 1_700_000_000_000,
      end_time: 1_700_018_000_000
    }
    expect(parseMiniMaxUsageItem({ ...base, current_interval_used_percent: '' })).toBeNull()
    expect(parseMiniMaxUsageItem({ ...base, current_interval_used_percent: '   ' })).toBeNull()
    expect(parseMiniMaxUsageItem({ ...base, current_interval_used_percent: '%' })).toBeNull()
    expect(parseMiniMaxUsageItem({ ...base, current_interval_used_percent: '19%%' })).toBeNull()
    expect(parseMiniMaxUsageItem({ ...base, current_interval_used_percent: '-1%' })).toBeNull()
    expect(
      parseMiniMaxUsageItem({
        ...base,
        current_interval_used_percent: '10%',
        current_interval_total_percent: '0%'
      })
    ).toBeNull()
  })
})

describe('fetchMiniMaxRateLimits (China endpoint & fallback)', () => {
  it('queries minimax.cn token_plan/remains_percent first with matching cookie origin and Referer', async () => {
    const recorded = installFakeHttpClient({
      sessionFetch: () => makeJsonResponse(M_PLAN_CN_PAYLOAD)
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(0)
    expect(result.weekly?.usedPercent).toBe(19)
    expect(result.weekly?.resetsAt).toBe(1798127125435)
    expect(recorded.sessionRequests).toEqual([
      {
        url: M_PLAN_CN_URL,
        referer: 'https://platform.minimax.cn/console/usage'
      }
    ])
    expect(recorded.cookieSetUrls).toEqual(['https://www.minimax.cn'])
  })

  it('falls back to minimaxi.com for legacy CN cookie accounts with aligned origin and Referer', async () => {
    const recorded = installFakeHttpClient({
      sessionFetch: (url) =>
        url === M_PLAN_CN_URL
          ? makeJsonResponse({ base_resp: { status_code: 0 }, model_remains: [] })
          : makeJsonResponse(LEGACY_PAYLOAD)
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(35)
    expect(recorded.sessionRequests).toEqual([
      { url: M_PLAN_CN_URL, referer: 'https://platform.minimax.cn/console/usage' },
      { url: LEGACY_CN_URL, referer: 'https://platform.minimaxi.com/console/usage' }
    ])
    expect(recorded.cookieSetUrls).toEqual(['https://www.minimax.cn', 'https://www.minimaxi.com'])
  })

  it('preserves primary stale-token error when both CN cookie endpoints fail', async () => {
    const recorded = installFakeHttpClient({
      sessionFetch: (url) =>
        url === M_PLAN_CN_URL
          ? makeJsonResponse({ base_resp: { status_code: 1004, status_msg: 'expired' } })
          : makeJsonResponse({}, 502)
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('stale-token')
    expect(recorded.sessionRequests.map((req) => req.url)).toEqual([M_PLAN_CN_URL, LEGACY_CN_URL])
  })

  it('tries legacy minimaxi.com before minimax.cn for CN API-key requests', async () => {
    const recorded = installFakeHttpClient({
      apiKeyFetch: (url) =>
        url === LEGACY_CN_URL ? makeJsonResponse({}, 404) : makeJsonResponse(M_PLAN_CN_PAYLOAD)
    })

    const result = await fetchMiniMaxRateLimits({
      apiKey: 'sk-cp-test-key',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('ok')
    expect(result.weekly?.usedPercent).toBe(19)
    expect(recorded.apiKeyRequests.map((req) => req.url)).toEqual([LEGACY_CN_URL, M_PLAN_CN_URL])
  })

  it('clears overseas, minimax.cn, and minimaxi.com origins from the session cookie jar', async () => {
    const recorded = installFakeHttpClient({})

    await clearMiniMaxSessionCookieJar()

    expect(recorded.clearedOrigins).toEqual([
      new URL(OVERSEAS_URL).origin,
      'https://www.minimax.cn',
      'https://www.minimaxi.com'
    ])
  })

  it('does not send a fallback CN request if the signal aborts during the first attempt', async () => {
    const controller = new AbortController()
    const recorded = installFakeHttpClient({
      sessionFetch: () => {
        controller.abort()
        return makeJsonResponse({}, 502)
      }
    })

    await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn',
      signal: controller.signal
    })

    expect(recorded.sessionRequests.map((req) => req.url)).toEqual([M_PLAN_CN_URL])
  })

  it('reserves timeout budget for the legacy CN fallback when the primary host times out', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const controllers: AbortController[] = []
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController()
      controllers.push(controller)
      return controller.signal
    })
    const parent = new AbortController()
    const signals: (AbortSignal | null | undefined)[] = []
    const recorded = installFakeHttpClient({
      sessionFetch: (url, init) => {
        signals.push(init?.signal)
        if (url === M_PLAN_CN_URL) {
          controllers[0]?.abort(new DOMException('timed out', 'TimeoutError'))
          throw new DOMException('timed out', 'TimeoutError')
        }
        return makeJsonResponse(LEGACY_PAYLOAD)
      }
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn',
      signal: parent.signal
    })

    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(35)
    expect(timeoutSpy.mock.calls[0]?.[0]).toBe(7_500)
    expect(recorded.sessionRequests.map((req) => req.url)).toEqual([M_PLAN_CN_URL, LEGACY_CN_URL])
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
  })

  it('cancels unread non-2xx response bodies before trying the fallback CN endpoint', async () => {
    const primaryResponse = makeJsonResponse({ error: 'server error' }, 500)
    const cancelSpy = vi.spyOn(primaryResponse.body!, 'cancel')
    installFakeHttpClient({
      sessionFetch: (url) =>
        url === M_PLAN_CN_URL ? primaryResponse : makeJsonResponse(LEGACY_PAYLOAD)
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('ok')
    expect(cancelSpy).toHaveBeenCalledTimes(1)
  })

  it('preserves the full 10s legacy timeout for CN API-key requests and still falls back', async () => {
    vi.useFakeTimers()
    const controllers: AbortController[] = []
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController()
      controllers.push(controller)
      return controller.signal
    })
    const parent = new AbortController()
    const signals: (AbortSignal | null | undefined)[] = []
    const recorded = installFakeHttpClient({
      apiKeyFetch: (url, init) => {
        signals.push(init?.signal)
        if (url === LEGACY_CN_URL) {
          controllers[0]?.abort(new DOMException('timed out', 'TimeoutError'))
          throw new DOMException('timed out', 'TimeoutError')
        }
        return makeJsonResponse(M_PLAN_CN_PAYLOAD)
      }
    })

    const result = await fetchMiniMaxRateLimits({
      apiKey: 'sk-cp-test-key',
      endpointMode: 'cn',
      signal: parent.signal
    })

    expect(result.status).toBe('ok')
    expect(result.weekly?.usedPercent).toBe(19)
    expect(timeoutSpy.mock.calls[0]?.[0]).toBe(10_000)
    expect(timeoutSpy.mock.calls[1]?.[0]).toBe(15_000)
    expect(recorded.apiKeyRequests.map((req) => req.url)).toEqual([LEGACY_CN_URL, M_PLAN_CN_URL])
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
  })
})
