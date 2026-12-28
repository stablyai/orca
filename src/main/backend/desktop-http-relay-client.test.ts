import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_TELEMETRY_BATCH_URL,
  DESKTOP_USAGE_READING_METHOD
} from '#shared/backend/desktop-http-contract'
import {
  applySavedProxySettings,
  beginSavedProxyWaitForBackendRun,
  relayDesktopHttpFetch,
  relayTelemetryHttpFetch
} from '../host/desktop-http-relay'
import { relayUsageHttpFetch, relayUsageReading } from '../host/desktop-rate-limit-relay'
import { setDefaultProxySessionResolver } from '../network/electron-default-proxy-session'
import { setMainHttpClient, type MainHttpClient } from '../network/http-client'
import { CURSOR_USAGE_SUMMARY_URL } from '../rate-limits/providers/cursor/cursor-request-session'
import {
  CLAUDE_OAUTH_USAGE_URL,
  DEEPSEEK_BALANCE_URL
} from '../rate-limits/providers/usage-endpoints'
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

  const usageClient = () =>
    createDesktopRateLimitHttpClient(
      (method, params, signal = new AbortController().signal) =>
        method === DESKTOP_USAGE_READING_METHOD
          ? relayUsageReading(params, signal)
          : relayUsageHttpFetch(params, signal),
      new AbortController().signal
    )

  it('never lets one usage provider cookie reach another provider request', async () => {
    const sent: { host: string; partition: string | null; cookies: string[] }[] = []
    const jars = new Map<string, Map<string, string>>()
    const jarOf = (partition: string): Map<string, string> => {
      const jar = jars.get(partition) ?? new Map<string, string>()
      jars.set(partition, jar)
      return jar
    }
    const send = (partition: string | null, url: string, init?: RequestInit): Response => {
      const header = new Headers(init?.headers).get('cookie')
      const jar = partition === null ? [] : [...jarOf(partition)].map(([k, v]) => `${k}=${v}`)
      const { host, pathname } = new URL(url)
      sent.push({ host, partition, cookies: header ? [...jar, header] : jar })
      return Response.json(pathname.endsWith('/orgs') ? [{ id: 'org_abc' }] : {}, {
        headers: { 'set-cookie': 'from=provider' }
      })
    }
    type PartitionSession = ReturnType<NonNullable<MainHttpClient['partitionSession']>>
    setMainHttpClient({
      fetch: async (url, init) => send(null, url, init),
      fetchFromPartition: async (partition, url, init) => send(partition, url, init),
      proxySession: () => null,
      partitionSession: (partition) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cookie readings use only these Session members.
        ({
          clearStorageData: async () => jarOf(partition).clear(),
          resolveProxy: async () => 'DIRECT',
          cookies: {
            set: async ({ name, value }: { name: string; value: string }) =>
              jarOf(partition).set(name, value)
          },
          fetch: async (url: string, init?: RequestInit) => send(partition, url, init)
        }) as unknown as PartitionSession
    })
    await applySavedProxySettings({})
    const client = usageClient()
    const token = { raw: 'cursor-secret', subject: 'user_1', expiresAtMs: null }
    const [, , , balance] = await Promise.all([
      client.readInMain?.({
        provider: 'minimax',
        cookie: '_token=minimax-secret',
        endpointMode: 'overseas'
      }),
      client.readInMain?.({ provider: 'opencode-go', cookie: 'auth=opencode-secret' }),
      client.readInMain?.({
        provider: 'cursor',
        url: CURSOR_USAGE_SUMMARY_URL,
        method: 'GET',
        token
      }),
      client.fetch(DEEPSEEK_BALANCE_URL)
    ])

    expect(balance.headers.get('set-cookie')).toBeNull()
    const seen = new Map(sent.map(({ host, partition, cookies }) => [host, { partition, cookies }]))
    expect(Object.fromEntries(seen)).toEqual({
      'platform.minimax.io': {
        partition: 'orca-minimax-rate-limit-fetch',
        cookies: ['_token=minimax-secret']
      },
      'opencode.ai': {
        partition: 'orca-opencode-go-rate-limit-fetch',
        cookies: ['auth=opencode-secret']
      },
      'cursor.com': {
        partition: 'orca-cursor-rate-limit-fetch',
        cookies: ['WorkosCursorSessionToken=user_1%3A%3Acursor-secret']
      },
      'api.deepseek.com': { partition: null, cookies: [] }
    })
    expect([...jars.values()].every((jar) => jar.size === 0)).toBe(true)

    const count = sent.length
    await expect(client.fetch('https://evil.example/usage')).rejects.toThrow('not allowed')
    await expect(
      client.readInMain?.({ provider: 'cursor', url: DEEPSEEK_BALANCE_URL, method: 'GET', token })
    ).rejects.toThrow('not allowed')
    await expect(
      client.fetch(DEEPSEEK_BALANCE_URL, { headers: { Cookie: 'auth=opencode-secret' } })
    ).rejects.toThrow('cannot carry cookies')
    expect(sent).toHaveLength(count)
  })

  it('keeps a refusal status and its retry header when the error body is oversized or stalls', async () => {
    let cancelled = 0
    setMainHttpClient({
      fetch: async (url) =>
        new Response(new ReadableStream({ cancel: () => void (cancelled += 1) }), {
          status: 429,
          headers: {
            'retry-after': '120',
            ...(url === DEEPSEEK_BALANCE_URL ? {} : { 'content-length': '2097153' })
          }
        }),
      proxySession: () => null
    })
    await applySavedProxySettings({})
    for (const url of [DEEPSEEK_BALANCE_URL, CLAUDE_OAUTH_USAGE_URL]) {
      const reply = await usageClient().fetch(url)
      expect([reply.status, reply.headers.get('retry-after')]).toEqual([429, '120'])
    }
    expect(cancelled).toBe(2)
  })
})
