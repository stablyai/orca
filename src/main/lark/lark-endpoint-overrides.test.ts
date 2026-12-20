import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  joinLarkRequestUrl,
  LARK_API_BASE_URL_ENV,
  LARK_WS_ENDPOINT_BASE_URL_ENV,
  LarkEndpointOverrideError,
  normalizeLarkBaseUrlOverride,
  resolveLarkApiBaseUrl,
  resolveLarkWsEndpointBaseUrl,
  sanitizeLarkUrlForLog
} from './lark-endpoint-overrides'
import { reportLarkConnectError } from './lark-probe-error'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { pullLarkWsEndpoint } from './lark-ws-endpoint'
import { LarkWsManager } from './lark-ws-manager'

const TEST_APP_ID = 'cli_a1b2c3d4e5f60099'
const TEST_APP_SECRET = 'sec_super_secret_value'

type RouteHandler = (req: IncomingMessage, body: string, res: ServerResponse) => void

async function startLocalServer(handler: RouteHandler): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf-8'), res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  const { port } = address satisfies AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

describe('Lark base URL overrides', () => {
  const closers: (() => Promise<void>)[] = []
  const managers: LarkWsManager[] = []
  const stores: LarkStateStore[] = []
  const savedApiEnv = process.env[LARK_API_BASE_URL_ENV]
  const savedWsEnv = process.env[LARK_WS_ENDPOINT_BASE_URL_ENV]

  afterEach(async () => {
    vi.restoreAllMocks()
    setMainHttpClient(null)
    if (savedApiEnv === undefined) {
      delete process.env[LARK_API_BASE_URL_ENV]
    } else {
      process.env[LARK_API_BASE_URL_ENV] = savedApiEnv
    }
    if (savedWsEnv === undefined) {
      delete process.env[LARK_WS_ENDPOINT_BASE_URL_ENV]
    } else {
      process.env[LARK_WS_ENDPOINT_BASE_URL_ENV] = savedWsEnv
    }
    for (const manager of managers.splice(0)) {
      manager.disconnectAll()
    }
    for (const store of stores.splice(0)) {
      store.close()
    }
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  it('validates base URLs strictly and normalizes whitespace and trailing slashes', () => {
    expect(normalizeLarkBaseUrlOverride('  https://gateway.example.com/proxy/  ')).toEqual({
      ok: true,
      value: 'https://gateway.example.com/proxy'
    })
    expect(normalizeLarkBaseUrlOverride('https://gateway.example.com///')).toEqual({
      ok: true,
      value: 'https://gateway.example.com'
    })
    expect(normalizeLarkBaseUrlOverride('http://gateway.example.com:8080/proxy//tenant/')).toEqual({
      ok: true,
      value: 'http://gateway.example.com:8080/proxy//tenant'
    })

    expect(normalizeLarkBaseUrlOverride('')).toMatchObject({ ok: false, reason: 'empty' })
    expect(normalizeLarkBaseUrlOverride('   \t\n ')).toMatchObject({ ok: false, reason: 'empty' })
    expect(normalizeLarkBaseUrlOverride('not-a-url')).toMatchObject({
      ok: false,
      reason: 'invalid'
    })
    expect(normalizeLarkBaseUrlOverride('https:gateway.example.com')).toMatchObject({
      ok: false,
      reason: 'invalid'
    })
    expect(normalizeLarkBaseUrlOverride('https:///gateway.example.com')).toMatchObject({
      ok: false,
      reason: 'invalid'
    })
    expect(normalizeLarkBaseUrlOverride('https://gateway.ex\tample.com/proxy')).toMatchObject({
      ok: false,
      reason: 'invalid'
    })
    expect(normalizeLarkBaseUrlOverride('https://gateway.example.com/pro xy')).toMatchObject({
      ok: false,
      reason: 'invalid'
    })
    expect(normalizeLarkBaseUrlOverride('wss://gateway.example.com/ws')).toMatchObject({
      ok: false,
      reason: 'protocol'
    })
    expect(normalizeLarkBaseUrlOverride('ftp://gateway.example.com')).toMatchObject({
      ok: false,
      reason: 'protocol'
    })
    expect(normalizeLarkBaseUrlOverride('https://user:pass@gateway.example.com')).toMatchObject({
      ok: false,
      reason: 'credentials'
    })
    expect(normalizeLarkBaseUrlOverride('https://@gateway.example.com')).toMatchObject({
      ok: false,
      reason: 'credentials'
    })
    expect(
      normalizeLarkBaseUrlOverride('https://gateway.example.com/proxy?token=secret')
    ).toMatchObject({
      ok: false,
      reason: 'query'
    })
    expect(normalizeLarkBaseUrlOverride('https://gateway.example.com/proxy?')).toMatchObject({
      ok: false,
      reason: 'query'
    })
    expect(normalizeLarkBaseUrlOverride('https://gateway.example.com/proxy#frag')).toMatchObject({
      ok: false,
      reason: 'query'
    })
    expect(
      normalizeLarkBaseUrlOverride(`https://gateway.example.com/${'a'.repeat(2050)}`)
    ).toMatchObject({
      ok: false,
      reason: 'too-long'
    })
  })

  it('joins paths without posix.join mangling, keeps interior slashes, and handles missing leading slash', () => {
    expect(joinLarkRequestUrl('https://gateway.example.com/proxy', '/open-apis/bot/v3/info')).toBe(
      'https://gateway.example.com/proxy/open-apis/bot/v3/info'
    )
    expect(joinLarkRequestUrl('https://gateway.example.com/proxy/', 'open-apis/bot/v3/info')).toBe(
      'https://gateway.example.com/proxy/open-apis/bot/v3/info'
    )
    expect(joinLarkRequestUrl('https://gateway.example.com', 'open-apis/bot/v3/info')).toBe(
      'https://gateway.example.com/open-apis/bot/v3/info'
    )
    expect(
      joinLarkRequestUrl(
        'https://gateway.example.com/proxy//tenant',
        '/open-apis/im/v1/messages?container_id=oc_1&page_token=tok'
      )
    ).toBe(
      'https://gateway.example.com/proxy//tenant/open-apis/im/v1/messages?container_id=oc_1&page_token=tok'
    )
    expect(joinLarkRequestUrl('https://ws.example.com/ws', '/callback/ws/endpoint')).toBe(
      'https://ws.example.com/ws/callback/ws/endpoint'
    )
  })

  it('returns default URLs when unset, falls back WS to API override, and keeps explicit overrides authoritative', () => {
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', undefined, {})).toBe(
      'https://open.feishu.cn'
    )
    expect(resolveLarkApiBaseUrl('https://open.larksuite.com', undefined, {})).toBe(
      'https://open.larksuite.com'
    )
    expect(resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', undefined, {})).toBe(
      'https://open.feishu.cn'
    )
    expect(resolveLarkWsEndpointBaseUrl('https://open.larksuite.com', undefined, {})).toBe(
      'https://open.larksuite.com'
    )

    const apiEnv = { [LARK_API_BASE_URL_ENV]: 'https://gateway.example.com/proxy/' }
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', undefined, apiEnv)).toBe(
      'https://gateway.example.com/proxy'
    )
    expect(resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', undefined, apiEnv)).toBe(
      'https://gateway.example.com/proxy'
    )

    const bothEnv = {
      [LARK_API_BASE_URL_ENV]: 'https://api.example.com/proxy/',
      [LARK_WS_ENDPOINT_BASE_URL_ENV]: 'https://ws.example.com/ws/'
    }
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', undefined, bothEnv)).toBe(
      'https://api.example.com/proxy'
    )
    expect(resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', undefined, bothEnv)).toBe(
      'https://ws.example.com/ws'
    )

    // Only WS override set: REST keeps the default host.
    const wsOnlyEnv = { [LARK_WS_ENDPOINT_BASE_URL_ENV]: 'https://ws.example.com/ws' }
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', undefined, wsOnlyEnv)).toBe(
      'https://open.feishu.cn'
    )
    expect(resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', undefined, wsOnlyEnv)).toBe(
      'https://ws.example.com/ws'
    )

    // Explicit test domainOverride / baseUrl wins even when it matches a default host or env is invalid.
    const invalidEnv = {
      [LARK_API_BASE_URL_ENV]: 'not-a-url',
      [LARK_WS_ENDPOINT_BASE_URL_ENV]: '   '
    }
    expect(
      resolveLarkApiBaseUrl('https://open.feishu.cn', 'https://open.feishu.cn/', invalidEnv)
    ).toBe('https://open.feishu.cn')
    expect(
      resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', 'https://open.feishu.cn/', invalidEnv)
    ).toBe('https://open.feishu.cn')
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', 'http://127.0.0.1:4321/', bothEnv)).toBe(
      'http://127.0.0.1:4321'
    )
    expect(
      resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', 'http://127.0.0.1:4321/', bothEnv)
    ).toBe('http://127.0.0.1:4321')
  })

  it('routes REST calls and WS discovery through configured env overrides with path prefixes', async () => {
    const restPaths: string[] = []
    const apiServer = await startLocalServer((req, _body, res) => {
      restPaths.push(req.url ?? '')
      if (req.url === '/proxy/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_proxy_1', expire: 7200 })
        return
      }
      if (req.url === '/proxy/open-apis/bot/v3/info') {
        sendJson(res, 200, {
          code: 0,
          bot: { open_id: 'ou_bot_proxy', app_name: 'ProxyBot', activate_status: 2 }
        })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(apiServer.close)

    const wsPaths: string[] = []
    const wsServer = await startLocalServer((req, _body, res) => {
      wsPaths.push(req.url ?? '')
      if (req.url === '/ws-gateway/callback/ws/endpoint') {
        sendJson(res, 200, { code: 1000040345, msg: 'stop after discovery check' })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(wsServer.close)

    process.env[LARK_API_BASE_URL_ENV] = `  ${apiServer.baseUrl}/proxy/  `
    process.env[LARK_WS_ENDPOINT_BASE_URL_ENV] = `${wsServer.baseUrl}/ws-gateway/`

    const client = new LarkRestClient({
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      region: 'feishu'
    })
    expect(client.baseUrl).toBe(`${apiServer.baseUrl}/proxy`)
    const info = await client.getBotInfo()
    expect(info).toEqual({ openId: 'ou_bot_proxy', appName: 'ProxyBot', activateStatus: 2 })
    expect(restPaths).toEqual([
      '/proxy/open-apis/auth/v3/tenant_access_token/internal',
      '/proxy/open-apis/bot/v3/info'
    ])

    const store = new LarkStateStore(':memory:')
    stores.push(store)
    const manager = new LarkWsManager({
      stateStore: store,
      isEnabled: () => true,
      handlers: {}
    })
    managers.push(manager)

    const started = await manager.connectApp({
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      region: 'feishu'
    })
    expect(started).toBe(true)
    await vi.waitFor(() => expect(wsPaths).toEqual(['/ws-gateway/callback/ws/endpoint']))
    expect(manager.getConnectionHistory(TEST_APP_ID)[0]?.detail).toBe(
      `${wsServer.baseUrl}/ws-gateway`
    )

    // pullLarkWsEndpoint uses the already-resolved domain verbatim without re-reading env overrides.
    const directServer = await startLocalServer((req, _body, res) => {
      if (req.url === '/direct/callback/ws/endpoint') {
        sendJson(res, 200, {
          code: 0,
          data: { URL: 'wss://ws-target.example.com/ws?service_id=42' }
        })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(directServer.close)

    const pulled = await pullLarkWsEndpoint({
      domain: `${directServer.baseUrl}/direct/`,
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET
    })
    expect(pulled).toEqual({
      ok: true,
      url: 'wss://ws-target.example.com/ws?service_id=42',
      serviceId: 42,
      rawConfig: undefined
    })
  })

  it('fails closed on invalid overrides without sending credentials to any host or leaking values', async () => {
    const fetchSpy = vi.fn<typeof fetch>()
    const mainFetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
    setMainHttpClient({
      fetch: mainFetchSpy,
      proxySession: () => null
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    // 1. Whitespace-only API override fails closed on REST and WS fallback.
    process.env[LARK_API_BASE_URL_ENV] = '   '
    delete process.env[LARK_WS_ENDPOINT_BASE_URL_ENV]
    let caughtApiError: unknown
    try {
      new LarkRestClient({
        appId: TEST_APP_ID,
        appSecret: TEST_APP_SECRET,
        region: 'feishu',
        fetchImpl: fetchSpy
      })
    } catch (error) {
      caughtApiError = error
    }
    expect(caughtApiError).toBeInstanceOf(LarkEndpointOverrideError)
    const apiMessage = caughtApiError instanceof Error ? caughtApiError.message : ''
    expect(apiMessage).toContain(LARK_API_BASE_URL_ENV)
    expect(fetchSpy).not.toHaveBeenCalled()

    // 2. Secret-bearing invalid API override never leaks its value in thrown error or connect report.
    process.env[LARK_API_BASE_URL_ENV] = 'https://user:topsecret@gateway.example.com?key=leakme'
    let secretError: unknown
    try {
      new LarkRestClient({
        appId: TEST_APP_ID,
        appSecret: TEST_APP_SECRET,
        region: 'feishu',
        fetchImpl: fetchSpy
      })
    } catch (error) {
      secretError = error
    }
    expect(secretError).toBeInstanceOf(LarkEndpointOverrideError)
    const secretMessage = secretError instanceof Error ? secretError.message : ''
    expect(secretMessage).toContain(LARK_API_BASE_URL_ENV)
    expect(secretMessage).not.toContain('topsecret')
    expect(secretMessage).not.toContain('leakme')
    const reported = reportLarkConnectError('feishu', secretError, TEST_APP_SECRET)
    expect(reported.ok).toBe(false)
    expect(reported.detail).toContain(LARK_API_BASE_URL_ENV)
    expect(reported.detail).not.toContain('topsecret')
    expect(reported.detail).not.toContain('leakme')
    expect(fetchSpy).not.toHaveBeenCalled()

    // 3. Invalid WS override fails closed even when API override is valid; never falls back to public or API host.
    process.env[LARK_API_BASE_URL_ENV] = 'https://gateway.example.com/api'
    process.env[LARK_WS_ENDPOINT_BASE_URL_ENV] = 'wss://ws.example.com/ws?token=wssecret'

    const store = new LarkStateStore(':memory:')
    stores.push(store)
    const stateEvents: { state: string; detail?: string }[] = []
    const manager = new LarkWsManager({
      stateStore: store,
      isEnabled: () => true,
      handlers: {
        onStateChange: (_appId, state, detail) => {
          stateEvents.push({ state, detail })
        }
      }
    })
    managers.push(manager)

    const started = await manager.connectApp({
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      region: 'feishu'
    })
    expect(started).toBe(false)
    expect(manager.connectedAppIds()).toEqual([])
    expect(manager.getConnectionState(TEST_APP_ID)).toBe('failed')
    expect(manager.getFailureReason(TEST_APP_ID)).toBe('other')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mainFetchSpy).not.toHaveBeenCalled()

    const failedDetail = manager.getConnectionHistory(TEST_APP_ID)[0]?.detail ?? ''
    expect(failedDetail).toContain(LARK_WS_ENDPOINT_BASE_URL_ENV)
    expect(failedDetail).not.toContain('wssecret')
    expect(stateEvents).toEqual([{ state: 'failed', detail: failedDetail }])
    expect(warnSpy).toHaveBeenCalledWith(
      '[lark-ws] refusing to connect:',
      expect.stringContaining(LARK_WS_ENDPOINT_BASE_URL_ENV)
    )
    expect(
      sanitizeLarkUrlForLog('https://user:pass@gateway.example.com/proxy/?token=secret#frag')
    ).toBe('https://gateway.example.com/proxy')
  })

  it('uses the same default hosts as before when neither env var is set', () => {
    delete process.env[LARK_API_BASE_URL_ENV]
    delete process.env[LARK_WS_ENDPOINT_BASE_URL_ENV]

    const feishuClient = new LarkRestClient({
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      region: 'feishu'
    })
    const larkClient = new LarkRestClient({
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      region: 'lark'
    })
    expect(feishuClient.baseUrl).toBe('https://open.feishu.cn')
    expect(larkClient.baseUrl).toBe('https://open.larksuite.com')
  })
})
