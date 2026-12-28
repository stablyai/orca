import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_TELEMETRY_BATCH_URL } from '#shared/backend/desktop-http-contract'
import {
  applySavedProxySettings,
  beginSavedProxyWaitForBackendRun,
  relayDesktopHttpFetch,
  relayTelemetryHttpFetch
} from '../host/desktop-http-relay'
import { relayRateLimitHttpFetch } from '../host/desktop-rate-limit-http-relay'
import { setDefaultProxySessionResolver } from '../network/electron-default-proxy-session'
import { getMainHttpClient, setMainHttpClient, type MainHttpClient } from '../network/http-client'
import { fetchCursorDashboard } from '../rate-limits/providers/cursor/cursor-request-session'
import { fetchDeepSeekUsage } from '../rate-limits/providers/deepseek/deepseek-fetcher'
import {
  fetchMiniMaxWithSessionCookieJar,
  getMiniMaxEndpointUrl
} from '../rate-limits/providers/minimax/minimax-request-context'
import { fetchOpenCodeGoRateLimits } from '../rate-limits/providers/opencode-go/opencode-go-usage-fetcher'
import {
  isRateLimitSessionCookieSupported,
  setRateLimitHttpClient
} from '../rate-limits/rate-limit-http-client'
import { createDesktopRateLimitHttpClient } from './desktop-http-relay-client'

const VALID_TELEMETRY_PARAMS = {
  url: DESKTOP_TELEMETRY_BATCH_URL,
  method: 'POST',
  headers: [['content-type', 'application/json']],
  body: '{"batch":[]}',
  redirect: 'error',
  maxBytes: 1024
}

describe('desktop HTTP relay', () => {
  afterEach(() => {
    setRateLimitHttpClient(null)
    setMainHttpClient(null)
    setDefaultProxySessionResolver(null)
    beginSavedProxyWaitForBackendRun()
    vi.restoreAllMocks()
  })

  it('fails closed while the saved proxy is not applied, and recovers on a later request', async () => {
    let setProxyFails = true
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {
        if (setProxyFails) {
          throw new Error('setProxy failed')
        }
      },
      closeAllConnections: async () => {}
    }))
    setMainHttpClient({ fetch: async () => Response.json({ ok: true }), proxySession: () => null })
    const params = {
      url: 'https://jira.example.test/rest/api/3/myself',
      method: 'GET',
      headers: [],
      body: null,
      redirect: 'follow',
      maxBytes: 1024
    }
    const saved = { httpProxyUrl: 'http://proxy.test:3128', httpProxyBypassRules: '' }

    expect(await applySavedProxySettings(saved)).toBe(false)
    await expect(relayDesktopHttpFetch(params, new AbortController().signal)).rejects.toThrow(
      'saved network proxy'
    )
    setProxyFails = false
    expect((await relayDesktopHttpFetch(params, new AbortController().signal)).status).toBe(200)
  })

  it('enforces the fixed POST no-redirect telemetry boundary, waits for saved proxy, retries once on recovery, and aborts cleanly', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ status: 1 }))
    const gate = Promise.withResolvers<void>()
    let failSetProxy = false
    let setProxyCalls = 0
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {
        setProxyCalls += 1
        if (failSetProxy) {
          throw new Error('setProxy failed')
        }
        await gate.promise
      },
      closeAllConnections: async () => {}
    }))
    setMainHttpClient({ fetch: fetchSpy, proxySession: () => null })

    for (const bad of [
      { ...VALID_TELEMETRY_PARAMS, url: 'https://evil.example/batch/' },
      { ...VALID_TELEMETRY_PARAMS, method: 'GET' },
      { ...VALID_TELEMETRY_PARAMS, redirect: 'follow' }
    ]) {
      await expect(relayTelemetryHttpFetch(bad, new AbortController().signal)).rejects.toThrow()
    }

    // Waits until saved proxy for this run applies, then sends with credentials omitted.
    beginSavedProxyWaitForBackendRun()
    const waiting = relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal)
    await Promise.resolve()
    expect(fetchSpy).not.toHaveBeenCalled()
    const applying = applySavedProxySettings({
      httpProxyUrl: 'http://proxy.test:3128',
      httpProxyBypassRules: ''
    })
    gate.resolve()
    expect(await applying).toBe(true)
    expect((await waiting).status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledWith(
      DESKTOP_TELEMETRY_BATCH_URL,
      expect.objectContaining({ method: 'POST', redirect: 'error', credentials: 'omit' })
    )

    // Failed setup stays fail-closed, then recovers on the same run via one shared retry.
    beginSavedProxyWaitForBackendRun()
    failSetProxy = true
    expect(
      await applySavedProxySettings({
        httpProxyUrl: 'http://proxy.test:3128',
        httpProxyBypassRules: ''
      })
    ).toBe(false)
    await expect(
      relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal)
    ).rejects.toThrow('saved network proxy')
    failSetProxy = false
    const callsBefore = setProxyCalls
    const [a, b] = await Promise.all([
      relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal),
      relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal)
    ])
    expect([a.status, b.status, setProxyCalls - callsBefore]).toEqual([200, 200, 1])

    // Abort ends the proxy wait immediately without sending.
    beginSavedProxyWaitForBackendRun()
    const abort = new AbortController()
    const aborted = relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, abort.signal)
    abort.abort(new Error('backend stopped'))
    await expect(aborted).rejects.toThrow('backend stopped')
    expect(fetchSpy).toHaveBeenCalledTimes(3)
  })

  it('isolates provider cookies across rate-limit requests, enforces provider URLs, and scrubs leaked cookie values', async () => {
    const sent: {
      partition: string | null
      url: string
      cookies: string[]
      cookieHeader: string | null
    }[] = []
    const partitionCookies = new Map<string, Map<string, string>>()
    const getJar = (partition: string): Map<string, string> => {
      let jar = partitionCookies.get(partition)
      if (!jar) {
        jar = new Map()
        partitionCookies.set(partition, jar)
      }
      return jar
    }
    type PartitionSession = ReturnType<NonNullable<MainHttpClient['partitionSession']>>
    const makePartitionSession = (partition: string): PartitionSession =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rate-limit cookie sessions only invoke clearStorageData, setProxy, closeAllConnections, resolveProxy, cookies.set, and fetch on Electron.Session.
      ({
        clearStorageData: async () => {
          getJar(partition).clear()
        },
        setProxy: async () => {},
        closeAllConnections: async () => {},
        resolveProxy: async () => 'DIRECT',
        cookies: {
          set: async (details: { name: string; value: string }) => {
            getJar(partition).set(details.name, details.value)
          }
        },
        fetch: async (url: string, init?: RequestInit) => {
          const jar = getJar(partition)
          sent.push({
            partition,
            url,
            cookies: [...jar.entries()].map(([k, v]) => `${k}=${v}`),
            cookieHeader: new Headers(init?.headers).get('cookie')
          })
          if (url.includes('/console/api/orgs')) {
            return new Response(JSON.stringify([{ id: 'org_abc' }]), {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'set-cookie': 'leaked_oc=should_not_cross'
              }
            })
          }
          if (url.includes('/console/api/go/status')) {
            return new Response(
              JSON.stringify({
                access: {
                  meters: {
                    fiveHour: { usedMicroCents: 20, limitMicroCents: 100 },
                    week: { usedMicroCents: 10, limitMicroCents: 100 }
                  }
                }
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  'set-cookie': 'leaked_status=should_not_cross'
                }
              }
            )
          }
          if (url.includes('/console/api/billing/status')) {
            return Response.json({ balance: 0 })
          }
          return new Response(
            JSON.stringify({ base_resp: { status_code: 0 }, model_remains: [] }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'set-cookie': 'leaked_mm=should_not_cross'
              }
            }
          )
        }
      }) as unknown as PartitionSession

    const plainFetch = vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({
        partition: null,
        url,
        cookies: [],
        cookieHeader: new Headers(init?.headers).get('cookie')
      })
      return new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            {
              currency: 'USD',
              total_balance: '10.00',
              granted_balance: '0.00',
              topped_up_balance: '10.00'
            }
          ]
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json', 'set-cookie': 'plain_cookie=no' }
        }
      )
    })
    const fetchFromPartition = vi.fn(async (partition: string, url: string, init?: RequestInit) => {
      const jar = getJar(partition)
      sent.push({
        partition,
        url,
        cookies: [...jar.entries()].map(([k, v]) => `${k}=${v}`),
        cookieHeader: new Headers(init?.headers).get('cookie')
      })
      return Response.json({ billingCycleStart: '2026-12-01' })
    })
    const fetchThroughProxy = vi.fn(async () => Response.json({ five_hour: null }))

    setMainHttpClient({
      fetch: plainFetch,
      appliesConfiguredProxy: true,
      fetchThroughProxy,
      fetchFromPartition,
      proxySession: () => null,
      partitionSession: makePartitionSession
    })
    expect(await applySavedProxySettings({})).toBe(true)

    const lifetime = new AbortController()
    const callSpy = vi.fn((_method: string, params: unknown, signal?: AbortSignal) =>
      relayRateLimitHttpFetch(params, signal ?? new AbortController().signal)
    )
    const relayed = createDesktopRateLimitHttpClient(callSpy, lifetime.signal)
    setRateLimitHttpClient(relayed)

    // MiniMax cookie support comes from the limits client without modifying the global client.
    expect(isRateLimitSessionCookieSupported()).toBe(true)
    expect(relayed.appliesConfiguredProxy).toBe(true)

    const mmSecret = 'mm_tok_secret_111'
    const ocSecret = 'oc_sess_secret_222'
    const curSecret = 'cur_jwt_secret_333'

    const [mmRes, ocRes, curRes, dsRes] = await Promise.all([
      fetchMiniMaxWithSessionCookieJar({
        cookie: `_token=${mmSecret}`,
        endpoint: getMiniMaxEndpointUrl('overseas'),
        groupId: null,
        signal: new AbortController().signal
      }),
      fetchOpenCodeGoRateLimits(`__Host-console_session=${ocSecret}`),
      fetchCursorDashboard(
        'https://cursor.com/api/usage-summary',
        { subject: 'user_1', raw: curSecret, expiresAtMs: null },
        {}
      ),
      fetchDeepSeekUsage('ds-test-key', 'saved')
    ])

    expect(mmRes.response.status).toBe(200)
    expect(mmRes.response.headers.get('set-cookie')).toBeNull()
    expect(ocRes.status).toBe('ok')
    expect(curRes.status).toBe(200)
    expect(dsRes.status).toBe('ok')

    // Each provider's cookie appeared only on its own partition and host, never on another provider's request.
    const byHost = (host: string) => sent.filter((entry) => new URL(entry.url).hostname === host)
    const mmSent = byHost('platform.minimax.io')
    const ocSent = byHost('opencode.ai')
    const curSent = byHost('cursor.com')
    const dsSent = byHost('api.deepseek.com')
    expect(mmSent).toHaveLength(1)
    expect(mmSent[0].partition).toBe('orca-minimax-rate-limit-fetch')
    expect(mmSent[0].cookies).toEqual([`_token=${mmSecret}`])
    expect(ocSent.length).toBeGreaterThanOrEqual(2)
    for (const entry of ocSent) {
      expect(entry.partition).toBe('orca-opencode-go-rate-limit-fetch')
      expect(entry.cookies).toEqual([`__Host-console_session=${ocSecret}`])
      expect(entry.cookieHeader).toBeNull()
    }
    expect(curSent).toHaveLength(1)
    expect(curSent[0].partition).toBe('orca-cursor-rate-limit-fetch')
    expect(curSent[0].cookies).toEqual([`WorkosCursorSessionToken=user_1%3A%3A${curSecret}`])
    expect(dsSent).toHaveLength(1)
    expect(dsSent[0].partition).toBeNull()
    expect(dsSent[0].cookies).toEqual([])
    expect(dsSent[0].cookieHeader).toBeNull()

    // Every partition cookie jar is cleared after completion.
    for (const jar of partitionCookies.values()) {
      expect(jar.size).toBe(0)
    }

    // Main rejects non-provider URLs, cross-provider cookie URLs, Cookie headers on plain requests, and non-Claude proxy overrides.
    for (const bad of [
      {
        kind: 'plain',
        url: 'https://evil.example/usage',
        method: 'GET',
        headers: [],
        body: null,
        redirect: 'error',
        maxBytes: 1024
      },
      {
        kind: 'plain',
        url: 'https://api.deepseek.com/user/balance',
        method: 'GET',
        headers: [['Cookie', `_token=${mmSecret}`]],
        body: null,
        redirect: 'error',
        maxBytes: 1024
      },
      {
        kind: 'plain',
        url: 'https://api.deepseek.com/user/balance',
        method: 'GET',
        headers: [],
        body: null,
        redirect: 'error',
        maxBytes: 1024,
        proxy: { httpProxyUrl: 'http://proxy.test:3128' }
      },
      {
        kind: 'minimax-cookie',
        mode: 'session-cookie-jar',
        endpoint: 'https://opencode.ai/console/api/orgs',
        cookie: `_token=${mmSecret}`,
        groupId: null,
        maxBytes: 1024
      },
      {
        kind: 'opencode-cookie',
        url: 'https://cursor.com/api/usage-summary',
        headers: [],
        redirect: 'error',
        maxBytes: 1024,
        authCookies: [{ name: '__Host-console_session', value: ocSecret }]
      },
      {
        kind: 'cursor-cookie',
        url: 'https://api.deepseek.com/user/balance',
        method: 'GET',
        subject: 'user_1',
        rawToken: curSecret
      }
    ]) {
      await expect(relayRateLimitHttpFetch(bad, new AbortController().signal)).rejects.toThrow()
    }

    // beforeSend runs synchronously in the backend before crossing to main; throwing skips the relay call.
    const callsBeforeHook = callSpy.mock.calls.length
    await expect(
      relayed.fetch('https://api.anthropic.com/api/oauth/usage', {
        beforeSend: () => {
          throw new Error('blocked before send')
        }
      })
    ).rejects.toThrow('blocked before send')
    expect(callSpy.mock.calls.length).toBe(callsBeforeHook)

    // Claude per-account proxy relays through main's fetchThroughProxy.
    await relayed.fetchThroughProxy!(
      { httpProxyUrl: 'http://claude-proxy.test:3128', httpProxyBypassRules: '' },
      'https://api.anthropic.com/api/oauth/usage',
      { method: 'GET' }
    )
    expect(fetchThroughProxy).toHaveBeenCalledWith(
      { httpProxyUrl: 'http://claude-proxy.test:3128', httpProxyBypassRules: '' },
      'https://api.anthropic.com/api/oauth/usage',
      expect.objectContaining({ method: 'GET', credentials: 'omit' })
    )

    // Cookie secrets never leak into thrown error messages returning to the backend.
    setMainHttpClient({
      fetch: plainFetch,
      proxySession: () => null,
      partitionSession: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opencode-go cookie session setup only invokes clearStorageData, setProxy, closeAllConnections, resolveProxy, cookies.set, and fetch on Electron.Session.
        ({
          clearStorageData: async () => {},
          setProxy: async () => {},
          closeAllConnections: async () => {},
          resolveProxy: async () => 'DIRECT',
          cookies: {
            set: async () => {
              throw new Error(`failed storing ${ocSecret}`)
            }
          },
          fetch: async () => Response.json({})
        }) as unknown as PartitionSession
    })
    await expect(
      relayRateLimitHttpFetch(
        {
          kind: 'opencode-cookie',
          url: 'https://opencode.ai/console/api/orgs',
          headers: [],
          redirect: 'error',
          maxBytes: 1024,
          authCookies: [{ name: '__Host-console_session', value: ocSecret }]
        },
        new AbortController().signal
      )
    ).rejects.toThrow(/\[REDACTED\]/)
    // Global client stays unaffected when only rate-limit override is installed.
    setMainHttpClient(null)
    expect(getMainHttpClient().partitionSession).toBeUndefined()
    expect(isRateLimitSessionCookieSupported()).toBe(true)
  })
})
