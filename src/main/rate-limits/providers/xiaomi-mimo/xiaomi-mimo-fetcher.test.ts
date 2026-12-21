import type { Session } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient, type MainHttpClient } from '../../../network/http-client'
import { fetchXiaomiMimoRateLimits } from './xiaomi-mimo-fetcher'
import {
  parseXiaomiMimoPercent,
  parseXiaomiMimoPeriodEnd,
  resolveXiaomiMimoUsedPercent
} from './xiaomi-mimo-fetcher-data'

const USAGE_URL = 'https://mimo.mi.com/platform/api/v1/tokenPlan/usage'
const DETAIL_URL = 'https://mimo.mi.com/platform/api/v1/tokenPlan/detail'

/** The console reports a 0-1 fraction; the plan total is the documented 38,374,860,149 / 132,000,000,000. */
const USAGE_PAYLOAD = {
  code: 0,
  data: {
    monthUsage: {
      percent: 0.1,
      items: [
        { name: 'month_total_token', used: 13_200_000_000, limit: 132_000_000_000, percent: 0.1 }
      ]
    },
    usage: {
      percent: 0.2907,
      items: [
        {
          name: 'plan_total_token',
          used: 38_374_860_149,
          limit: 132_000_000_000,
          percent: 0.2907
        },
        {
          name: 'compensation_total_token',
          used: 5_000_000_000,
          limit: 10_000_000_000,
          percent: 0.5
        }
      ]
    }
  }
}

const DETAIL_PAYLOAD = {
  code: 0,
  data: {
    planCode: 'standard:year',
    planName: 'MiMo 标准版',
    currentPeriodEnd: '2027-11-19 23:59:59',
    expired: false,
    enableAutoRenew: true
  }
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function installFakeHttpClient(handler: (url: string) => Response | Promise<Response>): {
  sessionRequests: string[]
} {
  const sessionRequests: string[] = []

  const sessionStub = {
    clearStorageData: async () => {},
    cookies: { set: async () => {} },
    fetch: async (url: string) => {
      sessionRequests.push(url)
      return handler(url)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise clearStorageData, cookies.set, and fetch on the partition Session.
  const partitionSession = sessionStub as unknown as Session

  const client: MainHttpClient = {
    fetch: async () => makeJsonResponse({}, 500),
    proxySession: () => null,
    partitionSession: () => partitionSession
  }
  setMainHttpClient(client)
  return { sessionRequests }
}

afterEach(() => {
  setMainHttpClient(null)
  vi.useRealTimers()
})

describe('xiaomi-mimo percent parsing', () => {
  it('scales the 0-1 fraction to a percentage and clamps it', () => {
    expect(parseXiaomiMimoPercent(0.2907)).toBe(29)
    expect(parseXiaomiMimoPercent('0.1')).toBe(10)
    expect(parseXiaomiMimoPercent(29.07)).toBe(29)
    expect(parseXiaomiMimoPercent(1.5)).toBe(2)
    expect(parseXiaomiMimoPercent(-1)).toBeNull()
    expect(parseXiaomiMimoPercent('')).toBeNull()
    expect(parseXiaomiMimoPercent('   ')).toBeNull()
  })

  it('falls back to the reported counts when no percent is present', () => {
    expect(
      resolveXiaomiMimoUsedPercent(null, { used: 38_374_860_149, limit: 132_000_000_000 })
    ).toBe(29)
    expect(resolveXiaomiMimoUsedPercent(null, { used: 10, limit: 0 })).toBeNull()
    expect(resolveXiaomiMimoUsedPercent(null, null)).toBeNull()
  })

  it('reads the plan period end as UTC', () => {
    expect(parseXiaomiMimoPeriodEnd(DETAIL_PAYLOAD)).toBe(Date.parse('2027-11-19T23:59:59Z'))
    expect(parseXiaomiMimoPeriodEnd(null)).toBeNull()
  })
})

describe('fetchXiaomiMimoRateLimits', () => {
  it('maps the month bucket to the session bar and the plan total to the plan bar', async () => {
    const recorded = installFakeHttpClient((url) =>
      url === DETAIL_URL ? makeJsonResponse(DETAIL_PAYLOAD) : makeJsonResponse(USAGE_PAYLOAD)
    )

    const result = await fetchXiaomiMimoRateLimits({ cookie: 'serviceToken=abc' })

    expect(result.status).toBe('ok')
    expect(result.session).toEqual({
      usedPercent: 10,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    })
    expect(result.weekly).toEqual({
      usedPercent: 29,
      windowMinutes: 10_080,
      resetsAt: Date.parse('2027-11-19T23:59:59Z'),
      resetDescription: null
    })
    expect(recorded.sessionRequests).toEqual([USAGE_URL, DETAIL_URL])
  })

  it('keeps the usage reading when the plan detail request fails', async () => {
    installFakeHttpClient((url) =>
      url === DETAIL_URL ? makeJsonResponse({}, 500) : makeJsonResponse(USAGE_PAYLOAD)
    )

    const result = await fetchXiaomiMimoRateLimits({ cookie: 'serviceToken=abc' })

    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(10)
    expect(result.weekly?.usedPercent).toBe(29)
    expect(result.weekly?.resetsAt).toBeNull()
  })

  it('reports a rejected cookie as a stale token', async () => {
    installFakeHttpClient(() => makeJsonResponse({}, 401))

    const result = await fetchXiaomiMimoRateLimits({ cookie: 'serviceToken=abc' })

    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('stale-token')
    expect(result.usageMetadata?.credentialSource).toBe('session-cookie')
  })

  it('reports a payload error as an unavailable usage', async () => {
    installFakeHttpClient(() => makeJsonResponse({ code: 401, message: '未登录' }))

    const result = await fetchXiaomiMimoRateLimits({ cookie: 'serviceToken=abc' })

    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('usage-unavailable')
  })

  it('reports a missing cookie as an unavailable provider', async () => {
    const result = await fetchXiaomiMimoRateLimits({ cookie: '   ' })

    expect(result.status).toBe('unavailable')
    expect(result.usageMetadata?.failureKind).toBe('missing-credentials')
  })
})
