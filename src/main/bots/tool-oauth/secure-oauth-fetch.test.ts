import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect as netConnect, type Socket } from 'node:net'
import * as tls from 'node:tls'
import type { Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import type { ProxySession } from '../../network/electron-default-proxy-session'
import { fetchWithNodeEnvProxy } from '../../network/node-env-proxy-fetch'
import { createSelfSignedCertForHost } from '../../network/node-env-proxy-fetch.test-fixture'
import { applyProxySettingsToSession } from '../../network/proxy-settings'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import { OAuthFetchRefused, secureOAuthFetch } from './secure-oauth-fetch'

type Cleanups = (() => Promise<void> | void)[]

const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

const APP_HOST = 'app.example.test'
const APP_ORIGIN = `https://${APP_HOST}`
const APP_URL = `${APP_ORIGIN}/mcp`
const INTERNAL_HOST = 'internal.example.test'

function listen(
  server: ReturnType<typeof createHttpServer> | HttpsServer,
  cleanups: Cleanups
): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected TCP address'))
        return
      }
      cleanups.push(() => {
        sockets.forEach((socket) => socket.destroy())
        return new Promise<void>((done) => server.close(() => done()))
      })
      resolve(addr.port)
    })
  })
}

async function startHttpsServer(
  host: string,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  cleanups: Cleanups
): Promise<number> {
  const { key, cert } = createSelfSignedCertForHost(host)
  const port = await listen(createHttpsServer({ key, cert }, handler), cleanups)
  const defaultCas = tls.getCACertificates('default')
  tls.setDefaultCACertificates([...defaultCas, cert])
  cleanups.push(() => tls.setDefaultCACertificates(defaultCas))
  return port
}

async function startConnectProxy(
  routes: Readonly<Record<string, number>>,
  cleanups: Cleanups,
  onHttp?: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ port: number; connects: string[]; httpUrls: string[] }> {
  const connects: string[] = []
  const httpUrls: string[] = []
  const server = createHttpServer((req, res) => {
    httpUrls.push(req.url ?? '')
    if (onHttp) {
      onHttp(req, res)
    } else {
      res.writeHead(405).end()
    }
  })
  server.on('connect', (req, client: Socket, head) => {
    const authority = req.url ?? ''
    connects.push(authority)
    const targetPort = routes[authority]
    if (!targetPort) {
      client.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      client.destroy()
      return
    }
    const upstream = netConnect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) {
        upstream.write(head)
      }
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
  })
  return { port: await listen(server, cleanups), connects, httpUrls }
}

function handleFakeOAuthApp(req: IncomingMessage, res: ServerResponse): void {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  }
  if (req.url === '/mcp') {
    json(
      401,
      { error: 'unauthorized' },
      {
        'www-authenticate': `Bearer resource_metadata="${APP_ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="read"`
      }
    )
  } else if (req.url === '/.well-known/oauth-protected-resource/mcp') {
    json(200, {
      resource: APP_URL,
      authorization_servers: [APP_ORIGIN],
      scopes_supported: ['read']
    })
  } else if (req.url === '/.well-known/oauth-authorization-server') {
    json(200, {
      issuer: APP_ORIGIN,
      authorization_endpoint: `${APP_ORIGIN}/authorize`,
      token_endpoint: `${APP_ORIGIN}/token`,
      registration_endpoint: `${APP_ORIGIN}/register`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none']
    })
  } else if (req.url === '/redirect-private') {
    res.writeHead(302, { location: `https://${INTERNAL_HOST}/secret` }).end()
  } else {
    json(404, {})
  }
}

const failingLookup = async (host: string): Promise<readonly string[]> => {
  throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
}

describe('secureOAuthFetch proxy routing', () => {
  const cleanups: Cleanups = []

  beforeEach(() => {
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    setMainHttpClient(null)
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('completes sign-in discovery through an HTTP CONNECT proxy when local DNS fails', async () => {
    const appPort = await startHttpsServer(APP_HOST, handleFakeOAuthApp, cleanups)
    const proxy = await startConnectProxy({ [`${APP_HOST}:443`]: appPort }, cleanups)
    vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${proxy.port}`)

    expect(await discoverBotToolAuth(APP_URL, { lookup: failingLookup })).toMatchObject({
      kind: 'oauth',
      issuer: APP_ORIGIN,
      resource: APP_URL,
      scope: 'read'
    })
    expect(proxy.connects).toContain(`${APP_HOST}:443`)
  })

  it('waits for proxy session readiness and follows Electron proxy rules for proxied vs direct URLs', async () => {
    const appPort = await startHttpsServer(APP_HOST, handleFakeOAuthApp, cleanups)
    const proxy = await startConnectProxy({ [`${APP_HOST}:443`]: appPort }, cleanups)
    const setProxyEntered = Promise.withResolvers<void>()
    const releaseSetProxy = Promise.withResolvers<void>()
    let appliedRule = 'DIRECT'
    const proxySessionImpl: ProxySession = {
      setProxy: async (config) => {
        setProxyEntered.resolve()
        await releaseSetProxy.promise
        appliedRule = config.proxyRules ? `PROXY 127.0.0.1:${proxy.port}` : 'DIRECT'
      },
      resolveProxy: async (targetUrl: string) =>
        new URL(targetUrl).hostname === INTERNAL_HOST ? 'DIRECT' : appliedRule
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: proxy readiness and lookup helpers only touch ProxySession methods.
    const proxySession = proxySessionImpl as unknown as Session

    const applying = applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: `http://127.0.0.1:${proxy.port}` },
      { env: {} }
    )
    setMainHttpClient({
      fetch: (url, init) =>
        fetchWithNodeEnvProxy(url, init, {
          HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
          NO_PROXY: INTERNAL_HOST
        }),
      proxySession: () => proxySession
    })

    const gated = secureOAuthFetch({ resource: APP_URL, lookup: failingLookup })(
      `${APP_ORIGIN}/.well-known/oauth-authorization-server`
    )
    // Wait until setProxy is mid-flight and drain microtasks so skipping the readiness wait reads stale DIRECT.
    await setProxyEntered.promise
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve()
    }
    releaseSetProxy.resolve()
    await applying

    expect((await gated).status).toBe(200)
    expect(await discoverBotToolAuth(APP_URL, { lookup: failingLookup })).toMatchObject({
      kind: 'oauth',
      issuer: APP_ORIGIN,
      resource: APP_URL,
      scope: 'read'
    })

    const secure = secureOAuthFetch({
      resource: APP_URL,
      lookup: async (host) => (host === INTERNAL_HOST ? ['10.0.0.5'] : failingLookup(host))
    })
    await expect(secure(`https://${INTERNAL_HOST}/token`)).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: `https://${INTERNAL_HOST}`
    })
  })

  it('treats a PAC rule with a DIRECT fallback as direct so local address checks still run', async () => {
    const appPort = await startHttpsServer(APP_HOST, handleFakeOAuthApp, cleanups)
    const proxy = await startConnectProxy({ [`${APP_HOST}:443`]: appPort }, cleanups)
    const proxySessionImpl: ProxySession = {
      setProxy: async () => undefined,
      resolveProxy: async (targetUrl: string) =>
        new URL(targetUrl).hostname === INTERNAL_HOST
          ? `PROXY 127.0.0.1:${proxy.port}; DIRECT`
          : `PROXY 127.0.0.1:${proxy.port}`
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: proxy readiness and lookup helpers only touch ProxySession methods.
    const proxySession = proxySessionImpl as unknown as Session

    setMainHttpClient({
      fetch: (url, init) =>
        fetchWithNodeEnvProxy(url, init, {
          HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`
        }),
      proxySession: () => proxySession
    })

    const secure = secureOAuthFetch({
      resource: APP_URL,
      lookup: async (host) => (host === INTERNAL_HOST ? ['10.0.0.5'] : failingLookup(host))
    })
    await expect(secure(`https://${INTERNAL_HOST}/token`)).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: `https://${INTERNAL_HOST}`
    })
    expect(proxy.connects).toEqual([])
  })

  it('still refuses literal private IP endpoints through a proxy unless the resource is a literal private IP', async () => {
    const privateIp = '10.0.0.5'
    const privatePort = await startHttpsServer(
      privateIp,
      (_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'),
      cleanups
    )
    const proxy = await startConnectProxy({ [`${privateIp}:443`]: privatePort }, cleanups)
    vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${proxy.port}`)

    const publicResourceFetch = secureOAuthFetch({ resource: APP_URL, lookup: failingLookup })
    await expect(publicResourceFetch(`https://${privateIp}/token`)).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: `https://${privateIp}`
    })
    await expect(publicResourceFetch('https://[fc00::1]/token')).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: 'https://[fc00::1]'
    })
    expect(proxy.connects).toEqual([])

    const privateResourceFetch = secureOAuthFetch({
      resource: `https://${privateIp}/mcp`,
      lookup: failingLookup
    })
    expect(await (await privateResourceFetch(`https://${privateIp}/token`)).text()).toBe(
      '{"ok":true}'
    )
    expect(proxy.connects).toEqual([`${privateIp}:443`])
  })

  it('refuses proxied localhost endpoints for a public resource while keeping localhost resources allowed', async () => {
    const proxy = await startConnectProxy({}, cleanups, (_req, res) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    )
    vi.stubEnv('ALL_PROXY', `http://127.0.0.1:${proxy.port}`)
    vi.stubEnv('NO_PROXY', '<-loopback>')

    const localhostOrigin = 'http://localhost:43123'
    const publicResourceFetch = secureOAuthFetch({ resource: APP_URL, lookup: failingLookup })
    await expect(publicResourceFetch(`${localhostOrigin}/token`)).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: localhostOrigin
    })
    await expect(publicResourceFetch('https://sub.localhost/token')).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: 'https://sub.localhost'
    })
    await expect(publicResourceFetch('https://localhost./token')).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: 'https://localhost.'
    })
    expect(proxy.httpUrls).toEqual([])
    expect(proxy.connects).toEqual([])

    const localhostResourceFetch = secureOAuthFetch({
      resource: `${localhostOrigin}/mcp`,
      lookup: failingLookup
    })
    expect(await (await localhostResourceFetch(`${localhostOrigin}/token`)).text()).toBe(
      '{"ok":true}'
    )
    expect(proxy.httpUrls).toEqual([`${localhostOrigin}/token`])
  })

  it('refuses a direct private redirect from a proxied resource', async () => {
    const appPort = await startHttpsServer(APP_HOST, handleFakeOAuthApp, cleanups)
    const proxy = await startConnectProxy({ [`${APP_HOST}:443`]: appPort }, cleanups)
    vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${proxy.port}`)
    vi.stubEnv('NO_PROXY', INTERNAL_HOST)

    const secure = secureOAuthFetch({
      resource: APP_URL,
      lookup: async (host) => (host === INTERNAL_HOST ? ['10.0.0.5'] : failingLookup(host))
    })
    await expect(secure(`${APP_ORIGIN}/redirect-private`)).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: `https://${INTERNAL_HOST}`
    })
    expect(proxy.connects).toEqual([`${APP_HOST}:443`])
  })

  it('still refuses private resolution and lookup failure when no proxy is configured', async () => {
    const lookup = async (host: string) =>
      host === INTERNAL_HOST ? ['10.0.0.5'] : ['93.184.216.34']
    const secure = secureOAuthFetch({ resource: APP_URL, lookup })
    await expect(secure(`https://${INTERNAL_HOST}/token`)).rejects.toMatchObject({
      code: 'private-endpoint',
      origin: `https://${INTERNAL_HOST}`
    })

    const failing = secureOAuthFetch({ resource: APP_URL, lookup: failingLookup })
    await expect(failing(`${APP_ORIGIN}/token`)).rejects.toBeInstanceOf(OAuthFetchRefused)
    await expect(failing(`${APP_ORIGIN}/token`)).rejects.toMatchObject({
      code: 'lookup-failed',
      origin: APP_ORIGIN
    })
  })
})

describe('the fetch every sign-in request goes through', () => {
  const lookup = async (host: string) =>
    host === 'internal.example' ? ['10.0.0.5'] : ['93.184.216.34']

  it('refuses plain http off this machine and a private endpoint for a public app', async () => {
    const fetch = async () => new Response('{}')
    const secure = secureOAuthFetch({ resource: 'https://app.example/mcp', lookup, fetch })
    await expect(secure('http://auth.example/token')).rejects.toMatchObject({ code: 'insecure' })
    await expect(secure('https://internal.example/token')).rejects.toMatchObject({
      code: 'private-endpoint'
    })
    expect(await (await secure('https://auth.example/token')).text()).toBe('{}')
  })

  it('keeps endpoint checks for a public app that also lists a private address', async () => {
    const fetch = async () => new Response('{}')
    const mixed = async (host: string) =>
      host === 'app.example' ? ['93.184.216.34', '::1'] : await lookup(host)
    const secure = secureOAuthFetch({ resource: 'https://app.example/mcp', lookup: mixed, fetch })
    await expect(secure('https://internal.example/token')).rejects.toMatchObject({
      code: 'private-endpoint'
    })
  })

  it('refuses to carry a body to another origin, and too many redirects', async () => {
    const fetch = async (url: string | URL) =>
      new Response(null, {
        status: 307,
        headers: { location: String(url).includes('loop') ? '/loop' : 'https://other.example/x' }
      })
    const secure = secureOAuthFetch({ resource: 'https://app.example/mcp', lookup, fetch })
    await expect(
      secure('https://auth.example/token', { method: 'POST', body: 'code=1' })
    ).rejects.toMatchObject({
      code: 'redirect-origin'
    })
    await expect(secure('https://auth.example/loop')).rejects.toMatchObject({
      code: 'too-many-redirects'
    })
  })

  it('bounds an address lookup that never answers by the request deadline', async () => {
    const hangingLookup = () => new Promise<readonly string[]>(() => undefined)
    const fetch = async () => new Response('{}')
    await expect(
      secureOAuthFetch({
        resource: 'https://app.example/mcp',
        lookup: hangingLookup,
        fetch,
        deadlineMs: 20
      })('https://auth.example/token')
    ).rejects.toMatchObject({ code: 'timeout' })
  })

  it('refuses an oversized body and an endpoint that never finishes', async () => {
    const big = async () => new Response(new Uint8Array(1024 * 1024 + 1))
    await expect(
      secureOAuthFetch({ resource: 'https://app.example/mcp', lookup, fetch: big })(
        'https://auth.example/m'
      )
    ).rejects.toBeInstanceOf(OAuthFetchRefused)
    const hang = (_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      )
    await expect(
      secureOAuthFetch({
        resource: 'https://app.example/mcp',
        lookup,
        fetch: hang,
        deadlineMs: 20
      })('https://auth.example/m')
    ).rejects.toMatchObject({ code: 'timeout' })
  })
})
