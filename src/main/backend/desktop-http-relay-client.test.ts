import { afterEach, describe, expect, it } from 'vitest'
import { applySavedProxySettings, relayDesktopHttpFetch } from '../host/desktop-http-relay'
import { setDefaultProxySessionResolver } from '../network/electron-default-proxy-session'
import { setMainHttpClient } from '../network/http-client'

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
})
