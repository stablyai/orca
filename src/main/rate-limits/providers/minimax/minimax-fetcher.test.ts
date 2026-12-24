import type { Session } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient, type MainHttpClient } from '../../../network/http-client'
import { fetchMiniMaxRateLimits } from './minimax-fetcher'
import { parseMiniMaxUsageItem } from './minimax-fetcher-data'

const M_PLAN_CN_URL = 'https://www.minimax.cn/backend/account/token_plan/remains_percent'
const LEGACY_CN_URL = 'https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains'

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

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function installFakeHttpClient(handlers: {
  sessionFetch?: (url: string) => Response | Promise<Response>
  apiKeyFetch?: (url: string) => Response | Promise<Response>
}): {
  sessionRequests: string[]
  apiKeyRequests: string[]
} {
  const sessionRequests: string[] = []
  const apiKeyRequests: string[] = []

  const sessionStub = {
    clearStorageData: async () => {},
    cookies: { set: async () => {} },
    fetch: async (url: string) => {
      sessionRequests.push(url)
      return handlers.sessionFetch ? await handlers.sessionFetch(url) : makeJsonResponse({}, 500)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise clearStorageData, cookies.set, and fetch on the partition Session.
  const partitionSession = sessionStub as unknown as Session

  const client: MainHttpClient = {
    fetch: async (url) => {
      apiKeyRequests.push(url)
      return handlers.apiKeyFetch ? await handlers.apiKeyFetch(url) : makeJsonResponse({}, 500)
    },
    proxySession: () => null,
    partitionSession: () => partitionSession
  }
  setMainHttpClient(client)
  return { sessionRequests, apiKeyRequests }
}

afterEach(() => {
  setMainHttpClient(null)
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

  it('rejects blank, malformed, and negative sentinel percent values', () => {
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
        current_interval_total_percent: '-1%'
      })
    ).toBeNull()
  })

  it('maps an unlimited window with total "0%" to 0% used instead of dropping the model', () => {
    const unlimited = parseMiniMaxUsageItem({
      model_name: 'general',
      start_time: 1_700_000_000_000,
      end_time: 1_700_018_000_000,
      current_interval_used_percent: '0%',
      current_interval_total_percent: '0%',
      current_interval_status: 3
    })
    expect(unlimited?.session.usedPercent).toBe(0)
  })
})

describe('fetchMiniMaxRateLimits (China endpoint & fallback)', () => {
  it('queries minimax.cn token_plan/remains_percent first for CN cookies', async () => {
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
    expect(recorded.sessionRequests).toEqual([M_PLAN_CN_URL])
  })

  it('falls back to minimaxi.com for legacy CN cookie accounts', async () => {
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
    expect(recorded.sessionRequests).toEqual([M_PLAN_CN_URL, LEGACY_CN_URL])
  })

  it('reports stale-token only when every CN cookie endpoint rejects the credential', async () => {
    installFakeHttpClient({
      sessionFetch: (url) =>
        url === M_PLAN_CN_URL
          ? makeJsonResponse({ base_resp: { status_code: 1016, status_msg: 'invalid api key' } })
          : makeJsonResponse({ base_resp: { status_code: 1004, status_msg: 'cookie expired' } })
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('stale-token')
    expect(result.usageMetadata?.credentialSource).toBe('session-cookie')
  })

  it('returns the legacy fallback outage instead of blaming a cookie minimax.cn rejected', async () => {
    const recorded = installFakeHttpClient({
      sessionFetch: (url) =>
        url === M_PLAN_CN_URL
          ? makeJsonResponse({ base_resp: { status_code: 1016, status_msg: 'invalid api key' } })
          : makeJsonResponse({}, 502)
    })

    const result = await fetchMiniMaxRateLimits({
      cookie: '_token=secret-token',
      endpointMode: 'cn'
    })

    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('server')
    expect(recorded.sessionRequests).toEqual([M_PLAN_CN_URL, LEGACY_CN_URL])
  })

  it('sends CN API keys only to the legacy minimaxi.com endpoint, never the minimax.cn console backend', async () => {
    const recorded = installFakeHttpClient({ apiKeyFetch: () => makeJsonResponse({}, 404) })

    const result = await fetchMiniMaxRateLimits({ apiKey: 'sk-cp-test-key', endpointMode: 'cn' })

    expect(result.status).toBe('error')
    expect(recorded.apiKeyRequests).toEqual([LEGACY_CN_URL])
    expect(recorded.sessionRequests).toEqual([])
  })
})
