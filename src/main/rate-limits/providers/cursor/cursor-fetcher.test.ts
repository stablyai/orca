import type { Session } from 'electron'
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
