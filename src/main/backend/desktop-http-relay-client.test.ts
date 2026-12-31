import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_TELEMETRY_BATCH_URL } from '#shared/backend/desktop-http-contract'
import {
  applySavedProxySettings,
  beginSavedProxyWaitForBackendRun,
  relayDesktopHttpFetch,
  relayTelemetryHttpFetch
} from '../host/desktop-http-relay'
import { setDefaultProxySessionResolver } from '../network/electron-default-proxy-session'
import { setMainHttpClient } from '../network/http-client'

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

  it('does not release usage data through a stale Jira retry after a backend restart', async () => {
    const sent: string[] = []
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {
        throw new Error('old proxy failed')
      },
      closeAllConnections: async () => {}
    }))
    setMainHttpClient({
      fetch: async (url) => {
        sent.push(url)
        return Response.json({})
      },
      proxySession: () => null
    })
    const signal = new AbortController().signal
    const applying = applySavedProxySettings({
      httpProxyUrl: 'http://old.test:3128',
      httpProxyBypassRules: ''
    })
    const jira = relayDesktopHttpFetch(
      {
        url: 'https://jira.example.test/rest/api/3/myself',
        method: 'GET',
        headers: [],
        body: null,
        redirect: 'follow',
        maxBytes: 1024
      },
      signal
    )
    beginSavedProxyWaitForBackendRun()
    const usage = relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, signal)
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {}
    }))
    expect(await applying).toBe(false)
    await expect(jira).rejects.toThrow('saved network proxy')
    expect(sent).toEqual([])
    await applySavedProxySettings({
      httpProxyUrl: 'http://new.test:3128',
      httpProxyBypassRules: ''
    })
    await usage
    expect(sent).toEqual([DESKTOP_TELEMETRY_BATCH_URL])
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
})
