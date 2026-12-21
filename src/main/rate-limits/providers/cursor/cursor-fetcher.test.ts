import type { Session } from 'electron'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import * as cursorAuth from './cursor-auth'
import { fetchCursorRateLimits } from './cursor-fetcher'
import { clearRejectedCursorTokens, isCursorTokenRejected } from './cursor-session-token'

const cliJwt = `e30.${Buffer.from(JSON.stringify({ sub: 'auth0|user_cli' })).toString('base64url')}.sig`
const ideJwt = `e30.${Buffer.from(JSON.stringify({ sub: 'auth0|user_ide' })).toString('base64url')}.sig`

function makeSession(raw: string, source: 'cli' | 'desktop'): cursorAuth.CursorAuthSession {
  const subject = source === 'cli' ? 'auth0|user_cli' : 'auth0|user_ide'
  return {
    email: `${source}@example.com`,
    displayName: null,
    membershipType: 'pro',
    subscriptionStatus: 'active',
    source,
    token: { raw, subject, expiresAtMs: null }
  }
}

afterEach(() => {
  clearRejectedCursorTokens()
  setMainHttpClient(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('uses only the resolved account for a web challenge and leaves a plain HTML denial alone', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-04T00:00:00Z'))
  vi.spyOn(cursorAuth, 'readCursorAuthSession').mockResolvedValue({
    status: 'ok',
    session: makeSession(ideJwt, 'desktop')
  })
  let challenge = false
  const bearerRequests: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers)
      if (url === 'https://cursor.com/api/usage-summary') {
        if (headers.get('Cookie')?.includes(cliJwt)) {
          return new Response(null, { status: 401 })
        }
        return new Response(null, {
          status: 403,
          headers: {
            'Content-Type': 'text/html',
            ...(challenge ? { 'cf-mitigated': 'challenge' } : {})
          }
        })
      }
      bearerRequests.push(url)
      if (
        headers.get('Authorization') !== `Bearer ${ideJwt}` ||
        headers.has('Cookie') ||
        init?.credentials !== 'omit' ||
        init.redirect !== 'manual'
      ) {
        return new Response(null, { status: 403 })
      }
      return Response.json({
        billingCycleStart: '2026-12-01T00:00:00Z',
        billingCycleEnd: '2026-12-08T00:00:00Z',
        planUsage: { totalPercentUsed: 37 }
      })
    }
  })

  const denied = await fetchCursorRateLimits()
  expect(denied.status).toBe('error')
  expect(bearerRequests).toEqual([])

  challenge = true
  const recovered = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: makeSession(cliJwt, 'cli') }
  })
  expect(recovered).toMatchObject({
    status: 'ok',
    monthly: { usedPercent: 37, windowMinutes: 10080 },
    usageMetadata: { credentialSource: 'desktop', authProvenance: '991d094f263c' }
  })
  expect(bearerRequests).toEqual([
    'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage'
  ])
})

const rpcCycle = { billingCycleStart: '2026-11-27', billingCycleEnd: '2026-12-27' }

async function challengedPeriod(
  reply: Response,
  membershipType = 'pro'
): Promise<ProviderRateLimits> {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-04T00:00:00Z'))
  vi.spyOn(cursorAuth, 'readCursorAuthSession').mockResolvedValue({ status: 'missing' })
  const proxy = { httpProxyUrl: 'https://proxy.invalid' }
  const jar = { cookies: { set: async () => {} }, clearStorageData: async () => {} }
  const destinations: string[] = []
  let rpcOptions: RequestInit | undefined
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url) => {
      destinations.push(url)
      return new Response(null, { status: 500 })
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the cookie jar is used with fetchFromPartition.
    partitionSession: () => jar as unknown as Session,
    fetchFromPartition: async (_partition, url, init, settings) => {
      if (url.endsWith('/api/usage-summary')) {
        return Response.json({
          membershipType,
          billingCycleStart: '2026-12-01',
          billingCycleEnd: '2027-01-01',
          individualUsage: {
            plan: { totalPercentUsed: 0 },
            onDemand: { enabled: true, totalPercentUsed: 18 }
          }
        })
      }
      if (url.endsWith('/api/dashboard/get-current-period-usage')) {
        return new Response(null, {
          status: 403,
          headers: { 'Content-Type': 'text/html', 'x-vercel-mitigated': 'challenge' }
        })
      }
      destinations.push(url)
      if (settings?.httpProxyUrl === proxy.httpProxyUrl) {
        rpcOptions = init
      }
      return reply
    }
  })
  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: makeSession(ideJwt, 'desktop') },
    networkProxySettings: proxy
  })
  expect(destinations).toEqual([
    'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage'
  ])
  expect(rpcOptions).toMatchObject({ credentials: 'omit', redirect: 'manual', method: 'POST' })
  return result
}

it('keeps the summary reset for idle monthly usage but accepts weekly zeros and monthly spend', async () => {
  const idle = await challengedPeriod(
    Response.json({ ...rpcCycle, planUsage: { totalPercentUsed: 0 } })
  )
  expect(idle.monthly).toMatchObject({ usedPercent: 0, resetsAt: 1798761600000 })
  const weekly = await challengedPeriod(
    Response.json({
      billingCycleStart: '2026-12-01',
      billingCycleEnd: '2026-12-08',
      planUsage: { totalPercentUsed: 0 }
    })
  )
  expect(weekly.monthly).toMatchObject({ usedPercent: 0, resetsAt: 1796688000000 })
  const active = await challengedPeriod(
    Response.json({ ...rpcCycle, planUsage: { totalPercentUsed: 32 } })
  )
  expect(active.monthly).toMatchObject({ usedPercent: 32, resetsAt: 1798329600000 })
  expect(active.buckets).toMatchObject([{ usedPercent: 18, resetsAt: 1798761600000 }])
})

it.each([
  ['omitted percentages', { ...rpcCycle, planUsage: {} }],
  ['spend alone', { ...rpcCycle, planUsage: { used: 12, limit: 40 } }],
  [
    'expired cycle',
    { ...rpcCycle, billingCycleEnd: '2026-12-02', planUsage: { totalPercentUsed: 10 } }
  ],
  ['unlimited plan', { ...rpcCycle, isUnlimited: true, planUsage: { totalPercentUsed: 10 } }]
])('keeps the valid summary when the RPC reports %s', async (_reason, payload) => {
  const result = await challengedPeriod(Response.json(payload))
  expect(result).toMatchObject({
    status: 'ok',
    monthly: { usedPercent: 0, resetsAt: 1798761600000 }
  })
})

it('does not reject the dashboard token or follow redirects when the optional RPC fails', async () => {
  const unauthorized = await challengedPeriod(new Response(null, { status: 401 }))
  expect(isCursorTokenRejected(ideJwt)).toBe(false)
  expect(unauthorized.monthly?.resetsAt).toBe(1798761600000)
  const redirect = await challengedPeriod(
    new Response(null, {
      status: 302,
      headers: { Location: 'https://redirect.invalid' }
    })
  )
  expect(redirect.monthly?.resetsAt).toBe(1798761600000)
})

it('honors RPC backoff even when an idle summary is available', async () => {
  const result = await challengedPeriod(
    new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
  )
  expect(result).toMatchObject({
    status: 'error',
    usageMetadata: { failureKind: 'rate-limited', retryAtMs: 1796342460000 }
  })
})

it('requires current usage for unified plans even when the summary has a zero', async () => {
  const idle = await challengedPeriod(
    Response.json({ ...rpcCycle, planUsage: { totalPercentUsed: 0 } }),
    'unified_pro'
  )
  expect(idle.monthly?.resetsAt).toBe(1798329600000)
  const failed = await challengedPeriod(new Response(null, { status: 500 }), 'unified_pro')
  expect(failed).toMatchObject({ status: 'error', usageMetadata: { failureKind: 'server' } })
})

it('sends the Cursor session cookie via an isolated partition cookie jar on desktop and clears it after fetch (#23612)', async () => {
  const cookiesSet: unknown[] = []
  const cleared: unknown[] = []
  const partitionFetch = vi.fn(async (_url: string, init?: RequestInit) => {
    // Partition fetch must use credentials: 'include' without a forbidden manual Cookie header.
    expect(init?.credentials).toBe('include')
    expect(init?.headers).not.toHaveProperty('Cookie')
    return Response.json({
      membershipType: 'pro',
      billingCycleStart: '2026-12-01T00:00:00Z',
      billingCycleEnd: '2027-01-01T00:00:00Z',
      individualUsage: { plan: { totalPercentUsed: 42 } }
    })
  })
  const fakeSession = {
    cookies: {
      set: async (details: unknown) => {
        cookiesSet.push(details)
      }
    },
    clearStorageData: async (opts: unknown) => {
      cleared.push(opts)
    },
    resolveProxy: async () => 'DIRECT',
    setProxy: async () => undefined,
    closeAllConnections: async () => undefined,
    fetch: partitionFetch
  }
  const defaultFetch = vi.fn()
  setMainHttpClient({
    fetch: defaultFetch,
    proxySession: () => null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the Session subset used by cursor-request-session.
    partitionSession: () => fakeSession as unknown as Session
  })

  const limits = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: makeSession(ideJwt, 'desktop') }
  })
  expect(limits.status).toBe('ok')
  expect(limits.monthly?.usedPercent).toBe(42)
  expect(defaultFetch).not.toHaveBeenCalled()
  expect(cookiesSet).toHaveLength(1)
  expect(cleared).toHaveLength(2)
})

it('falls back to a lower-priority Cursor IDE session on HTTP 401 and reads non-zero monthly current-period usage (#30244, #33465)', async () => {
  const cliSession = makeSession(cliJwt, 'cli')
  const ideSession = makeSession(ideJwt, 'desktop')
  vi.spyOn(cursorAuth, 'readCursorAuthSession').mockImplementation(async (opts) => {
    if (opts?.excludeTokens?.has(cliJwt) || isCursorTokenRejected(cliJwt)) {
      return { status: 'ok', session: ideSession }
    }
    return { status: 'ok', session: cliSession }
  })

  const seenCalls: string[] = []
  setMainHttpClient({
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers)
      const cookie = headers.get('Cookie') ?? ''
      seenCalls.push(`${init?.method ?? 'GET'} ${url} ${cookie.includes(ideJwt) ? 'ide' : 'cli'}`)
      if (cookie.includes(cliJwt)) {
        return new Response('unauthorized', { status: 401 })
      }
      if (url.endsWith('/api/usage-summary')) {
        return Response.json({
          membershipType: 'pro',
          billingCycleStart: '2026-12-01T00:00:00Z',
          billingCycleEnd: '2027-01-01T00:00:00Z',
          individualUsage: { plan: { totalPercentUsed: 0, used: 0, limit: 100 } }
        })
      }
      if (url.endsWith('/api/dashboard/get-current-period-usage')) {
        return Response.json({
          billingCycleStart: '2026-12-01T00:00:00Z',
          billingCycleEnd: '2027-01-01T00:00:00Z',
          planUsage: { totalPercentUsed: 84 }
        })
      }
      return new Response('not found', { status: 404 })
    },
    proxySession: () => null
  })

  const limits = await fetchCursorRateLimits()
  expect(limits.status).toBe('ok')
  expect(limits.monthly?.usedPercent).toBe(84)
  expect(limits.usageMetadata?.credentialSource).toBe('desktop')
  expect(seenCalls).toEqual([
    'GET https://cursor.com/api/usage-summary cli',
    'GET https://cursor.com/api/usage-summary ide',
    'POST https://cursor.com/api/dashboard/get-current-period-usage ide'
  ])

  // Subsequent poll skips the remembered 401 CLI token and goes straight to the IDE session.
  seenCalls.length = 0
  const second = await fetchCursorRateLimits()
  expect(second.status).toBe('ok')
  expect(second.monthly?.usedPercent).toBe(84)
  expect(seenCalls).toEqual([
    'GET https://cursor.com/api/usage-summary ide',
    'POST https://cursor.com/api/dashboard/get-current-period-usage ide'
  ])
})
