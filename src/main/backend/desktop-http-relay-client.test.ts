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
    setMainHttpClient({
      fetch: async () => Response.json({ ok: true }),
      proxySession: () => null
    })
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

  it('enforces the fixed HTTPS POST no-redirect batch endpoint at the main boundary for telemetry', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ status: 1 }))
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {},
      closeAllConnections: async () => {}
    }))
    setMainHttpClient({
      fetch: fetchSpy,
      proxySession: () => null
    })
    expect(await applySavedProxySettings({ httpProxyUrl: null, httpProxyBypassRules: null })).toBe(
      true
    )

    for (const bad of [
      { ...VALID_TELEMETRY_PARAMS, url: 'http://us.i.posthog.com/batch/' },
      { ...VALID_TELEMETRY_PARAMS, url: 'https://evil.example/batch/' },
      { ...VALID_TELEMETRY_PARAMS, url: `${DESKTOP_TELEMETRY_BATCH_URL}?extra=1` },
      { ...VALID_TELEMETRY_PARAMS, url: 'https://us.i.posthog.com/capture/' },
      { ...VALID_TELEMETRY_PARAMS, method: 'GET' },
      { ...VALID_TELEMETRY_PARAMS, redirect: 'follow' },
      { ...VALID_TELEMETRY_PARAMS, redirect: 'manual' }
    ]) {
      await expect(relayTelemetryHttpFetch(bad, new AbortController().signal)).rejects.toThrow()
    }
    expect(fetchSpy).not.toHaveBeenCalled()

    const reply = await relayTelemetryHttpFetch(
      VALID_TELEMETRY_PARAMS,
      new AbortController().signal
    )
    expect(reply.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith(
      DESKTOP_TELEMETRY_BATCH_URL,
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        credentials: 'omit'
      })
    )
  })

  it('waits for this backend run saved proxy before sending telemetry, retries once on recovery, fails closed while broken, and ends wait on abort', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ status: 1 }))
    const setProxyGate = Promise.withResolvers<void>()
    let failSetProxy = false
    let setProxyCalls = 0
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {
        setProxyCalls += 1
        if (failSetProxy) {
          throw new Error('setProxy failed')
        }
        await setProxyGate.promise
      },
      closeAllConnections: async () => {}
    }))
    setMainHttpClient({
      fetch: fetchSpy,
      proxySession: () => null
    })

    // 1. Before proxySettings arrives for this run, telemetry waits (does not send or drop).
    beginSavedProxyWaitForBackendRun()
    const inFlight = relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal)
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchSpy).not.toHaveBeenCalled()

    // 2. While applySavedProxySettings is still applying setProxy, telemetry keeps waiting.
    const applying = applySavedProxySettings({
      httpProxyUrl: 'http://proxy.test:3128',
      httpProxyBypassRules: ''
    })
    await Promise.resolve()
    expect(fetchSpy).not.toHaveBeenCalled()

    // 3. Once setProxy settles, the waiting request sends without being dropped.
    setProxyGate.resolve()
    expect(await applying).toBe(true)
    expect((await inFlight).status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // 4. Failed proxy setup fails closed while broken, then recovers on the same run via one shared retry.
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
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    failSetProxy = false
    const callsBeforeRecovery = setProxyCalls
    const [recoveredA, recoveredB] = await Promise.all([
      relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal),
      relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal)
    ])
    expect(recoveredA.status).toBe(200)
    expect(recoveredB.status).toBe(200)
    expect(setProxyCalls - callsBeforeRecovery).toBe(1)
    expect(fetchSpy).toHaveBeenCalledTimes(3)

    // 5. Invalid persisted proxy URL matches normal mode (falls back to direct with warning).
    beginSavedProxyWaitForBackendRun()
    failSetProxy = false
    expect(
      await applySavedProxySettings({
        httpProxyUrl: ':::invalid',
        httpProxyBypassRules: ''
      })
    ).toBe(true)
    expect(
      (await relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, new AbortController().signal)).status
    ).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(4)

    // 6. Aborting while waiting for proxySettings ends the wait immediately without sending.
    beginSavedProxyWaitForBackendRun()
    const abort = new AbortController()
    const abortedWait = relayTelemetryHttpFetch(VALID_TELEMETRY_PARAMS, abort.signal)
    abort.abort(new Error('backend stopped'))
    await expect(abortedWait).rejects.toThrow('backend stopped')
    expect(fetchSpy).toHaveBeenCalledTimes(4)
  })
})
