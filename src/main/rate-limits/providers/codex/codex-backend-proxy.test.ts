import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { getMainHttpClient, setMainHttpClient } from '../../../network/http-client'
import { type Cleanups, listen } from '../../../network/node-env-proxy-fetch.test-fixture'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { requestCodexBackend } from './codex-app-server-spawn'

function clearInheritedProxyEnv(): void {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
}

describe('headless SSH host proxy routing for Codex and node background requests', () => {
  const cleanups: Cleanups = []

  afterEach(async () => {
    setNetworkProxySettingsSource(null)
    setMainHttpClient(null)
    vi.unstubAllEnvs()
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('routes nodeHttpClient requests through a configured loopback proxy and bypasses rules', async () => {
    clearInheritedProxyEnv()
    const proxiedUrls: string[] = []
    const proxyServer = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      proxiedUrls.push(req.url ?? '')
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ via: 'proxy' }))
    })
    const proxyPort = await listen(proxyServer, cleanups)

    const directUrls: string[] = []
    const directServer = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      directUrls.push(req.url ?? '')
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ via: 'direct' }))
    })
    const directPort = await listen(directServer, cleanups)

    setMainHttpClient(null)
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: `http://127.0.0.1:${proxyPort}`,
      httpProxyBypassRules: 'bypass.example.test'
    }))

    const proxiedRes = await requestCodexBackend(
      'http://chatgpt.example.test/backend-api/wham/usage',
      {},
      {
        httpProxyUrl: `http://127.0.0.1:${proxyPort}`,
        httpProxyBypassRules: 'bypass.example.test'
      }
    )
    expect(await proxiedRes.json()).toEqual({ via: 'proxy' })
    expect(proxiedUrls).toEqual(['http://chatgpt.example.test/backend-api/wham/usage'])

    // Background getMainHttpClient().fetch() on remote host uses stored host proxy too.
    const bgRes = await getMainHttpClient().fetch('http://bg.example.test/check')
    expect(await bgRes.json()).toEqual({ via: 'proxy' })
    expect(proxiedUrls).toContain('http://bg.example.test/check')

    // Clearing host proxy leaves subsequent requests using no proxy override.
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: '', httpProxyBypassRules: '' }))
    const clearedRes = await getMainHttpClient().fetch(`http://127.0.0.1:${directPort}/health`)
    await cancelUnreadResponseBody(clearedRes)
    expect(directUrls).toEqual(['/health'])
    expect(proxiedUrls).not.toContain(`http://127.0.0.1:${directPort}/health`)
  })

  it('honors httpProxyBypassRules when networkProxySettings is passed on headless nodeHttpClient', async () => {
    const proxiedUrls: string[] = []
    const proxyServer = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      proxiedUrls.push(req.url ?? '')
      res.writeHead(200).end('proxied')
    })
    const proxyPort = await listen(proxyServer, cleanups)

    const directUrls: string[] = []
    const directServer = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      directUrls.push(req.url ?? '')
      res.writeHead(200).end('direct')
    })
    const directPort = await listen(directServer, cleanups)

    setMainHttpClient(null)
    // Bypass 127.0.0.1 so directServer receives the bypassed target instead of the loopback proxy.
    const bypassed = await requestCodexBackend(
      `http://127.0.0.1:${directPort}/bypassed`,
      {},
      {
        httpProxyUrl: `http://127.0.0.1:${proxyPort}`,
        httpProxyBypassRules: '127.0.0.1'
      }
    )
    expect(await bypassed.text()).toBe('direct')
    expect(directUrls).toEqual(['/bypassed'])
    expect(proxiedUrls).toEqual([])
  })

  it('keeps using client.fetch when client.appliesConfiguredProxy is true', async () => {
    const fetchSpy = vi.fn(async () => new Response('ok', { status: 200 }))
    const throughProxySpy = vi.fn(async () => new Response('unexpected', { status: 500 }))
    setMainHttpClient({
      appliesConfiguredProxy: true,
      fetch: fetchSpy,
      fetchThroughProxy: throughProxySpy,
      proxySession: () => null
    })

    const response = await requestCodexBackend(
      'https://chatgpt.com/backend-api/wham/usage',
      { headers: { Authorization: 'Bearer tok' } },
      { httpProxyUrl: 'http://127.0.0.1:8888', httpProxyBypassRules: '' }
    )
    await cancelUnreadResponseBody(response)
    expect(fetchSpy).toHaveBeenCalledWith('https://chatgpt.com/backend-api/wham/usage', {
      headers: { Authorization: 'Bearer tok' },
      credentials: 'omit'
    })
    expect(throughProxySpy).not.toHaveBeenCalled()
  })
})
