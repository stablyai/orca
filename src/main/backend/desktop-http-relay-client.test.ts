import { afterEach, describe, expect, it } from 'vitest'
import { DESKTOP_JIRA_HTTP_FETCH_METHOD } from '../../shared/backend/desktop-http-contract'
import { applySavedProxySettings, relayDesktopHttpFetch } from '../host/desktop-http-relay'
import { setDefaultProxySessionResolver } from '../network/electron-default-proxy-session'
import { setMainHttpClient } from '../network/http-client'
import { createDesktopHttpRelayFetch } from './desktop-http-relay-client'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00])

describe('desktop HTTP relay', () => {
  afterEach(() => {
    setMainHttpClient(null)
    setDefaultProxySessionResolver(null)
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

  it('returns the exact body and every header across the backend-to-main hop', async () => {
    const headers: [string, string][] = Array.from({ length: 300 }, (_, i) => [`x-h${i}`, 'v'])
    setMainHttpClient({
      fetch: async () =>
        new Response(PNG, { headers: [['content-type', 'text/plain; charset=utf-8'], ...headers] }),
      proxySession: () => null
    })
    const lifetime = new AbortController()
    const relayFetch = createDesktopHttpRelayFetch(
      (_method, params, signal) => relayDesktopHttpFetch(params, signal ?? lifetime.signal),
      DESKTOP_JIRA_HTTP_FETCH_METHOD,
      lifetime.signal
    )

    const response = await relayFetch('https://jira.example.test/a', {})

    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...PNG])
    expect(response.headers.get('x-h299')).toBe('v')
  })

  it('forwards a site custom CA certificate to the main HTTP client', async () => {
    let received: unknown
    setMainHttpClient({
      fetch: async (_url, init) => {
        received = init?.caCertificate
        return Response.json({ ok: true })
      },
      proxySession: () => null
    })
    const lifetime = new AbortController()
    const relayFetch = createDesktopHttpRelayFetch(
      (_method, params, signal) => relayDesktopHttpFetch(params, signal ?? lifetime.signal),
      DESKTOP_JIRA_HTTP_FETCH_METHOD,
      lifetime.signal
    )

    await relayFetch('https://jira.example.test/a', {}, undefined, 'custom-ca-pem')

    expect(received).toBe('custom-ca-pem')
  })
})
