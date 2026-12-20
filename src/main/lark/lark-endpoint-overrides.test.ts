import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LarkRestClient } from './lark-rest-client'
import { pullLarkWsEndpoint } from './lark-ws-endpoint'
import {
  joinLarkRequestUrl,
  LARK_API_BASE_URL_ENV,
  LARK_WS_ENDPOINT_BASE_URL_ENV,
  resolveLarkApiBaseUrl,
  resolveLarkWsEndpointBaseUrl
} from './lark-endpoint-overrides'

function env(values: Record<string, string>): NodeJS.ProcessEnv {
  return values
}

describe('Lark endpoint base URL overrides', () => {
  it('overrides only the default OpenAPI hosts and keeps explicit custom domains untouched', () => {
    const override = 'https://gateway.example.com/proxy/api/'
    expect(
      resolveLarkApiBaseUrl('https://open.feishu.cn', env({ [LARK_API_BASE_URL_ENV]: override }))
    ).toBe('https://gateway.example.com/proxy/api')
    expect(
      resolveLarkApiBaseUrl(
        'https://open.larksuite.com',
        env({ [LARK_API_BASE_URL_ENV]: override })
      )
    ).toBe('https://gateway.example.com/proxy/api')
    expect(
      resolveLarkApiBaseUrl(
        'https://open.larkoffice.com',
        env({ [LARK_API_BASE_URL_ENV]: override })
      )
    ).toBe('https://gateway.example.com/proxy/api')
    expect(
      resolveLarkApiBaseUrl(
        'https://accounts.feishu.cn',
        env({ [LARK_API_BASE_URL_ENV]: override })
      )
    ).toBe('https://accounts.feishu.cn')
    expect(
      resolveLarkApiBaseUrl('http://127.0.0.1:4321', env({ [LARK_API_BASE_URL_ENV]: override }))
    ).toBe('http://127.0.0.1:4321')
  })

  it('uses the WS override when set, otherwise falls back to the API override, and never changes OpenAPI when only WS is set', () => {
    const api = 'https://gateway.example.com/api/'
    const ws = 'https://ws-gateway.example.com/ws/'
    expect(
      resolveLarkApiBaseUrl('https://open.feishu.cn', env({ [LARK_WS_ENDPOINT_BASE_URL_ENV]: ws }))
    ).toBe('https://open.feishu.cn')
    expect(
      resolveLarkWsEndpointBaseUrl(
        'https://open.feishu.cn',
        env({ [LARK_API_BASE_URL_ENV]: api, [LARK_WS_ENDPOINT_BASE_URL_ENV]: ws })
      )
    ).toBe('https://ws-gateway.example.com/ws')
    expect(
      resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', env({ [LARK_API_BASE_URL_ENV]: api }))
    ).toBe('https://gateway.example.com/api')
    expect(
      resolveLarkWsEndpointBaseUrl(
        'http://127.0.0.1:4567',
        env({ [LARK_API_BASE_URL_ENV]: api, [LARK_WS_ENDPOINT_BASE_URL_ENV]: ws })
      )
    ).toBe('http://127.0.0.1:4567')
  })

  it('joins paths under a base path prefix while preserving trailing slashes and query strings', () => {
    expect(joinLarkRequestUrl('https://gateway.example.com/proxy', '/open-apis/bot/v3/info')).toBe(
      'https://gateway.example.com/proxy/open-apis/bot/v3/info'
    )
    expect(
      joinLarkRequestUrl(
        'https://gateway.example.com/proxy',
        '/open-apis/im/v1/messages?container_id=oc_1&page_token=tok'
      )
    ).toBe(
      'https://gateway.example.com/proxy/open-apis/im/v1/messages?container_id=oc_1&page_token=tok'
    )
    expect(joinLarkRequestUrl('https://gateway.example.com/proxy', '/open-apis/items/')).toBe(
      'https://gateway.example.com/proxy/open-apis/items/'
    )
    expect(
      joinLarkRequestUrl(
        'https://gateway.example.com/proxy/?tenant=abc',
        '/open-apis/items/?page=1'
      )
    ).toBe('https://gateway.example.com/proxy/open-apis/items/?tenant=abc&page=1')
    expect(
      resolveLarkApiBaseUrl(
        'https://open.feishu.cn',
        env({
          [LARK_API_BASE_URL_ENV]: 'https://gateway.example.com/proxy/?next=https://keep.example/'
        })
      )
    ).toBe('https://gateway.example.com/proxy?next=https://keep.example/')
  })

  it('rejects invalid overrides with one warning that does not leak the value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const secret = 'https://user:super-secret@gateway.example.com'
    const invalidEnv = env({ [LARK_API_BASE_URL_ENV]: secret })
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', invalidEnv)).toBe(
      'https://open.feishu.cn'
    )
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', invalidEnv)).toBe(
      'https://open.feishu.cn'
    )
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).not.toContain('super-secret')
    expect(String(warn.mock.calls[0]?.[0])).not.toContain('user')

    for (const invalid of [
      'ftp://gateway.example.com/prefix',
      'not-a-url',
      'http:gateway.example.com',
      'https:///gateway.example.com',
      'https:\\\\gateway.example.com',
      'https://gateway.example.com/path\r\nInjected: 1',
      'https://gateway.example.com/path with spaces',
      'https://@gateway.example.com/prefix'
    ]) {
      expect(
        resolveLarkApiBaseUrl('https://open.feishu.cn', env({ [LARK_API_BASE_URL_ENV]: invalid }))
      ).toBe('https://open.feishu.cn')
    }
    warn.mockRestore()
  })
})

describe('Lark endpoint overrides on real request paths', () => {
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    vi.unstubAllEnvs()
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  async function startServer(
    handler: (req: IncomingMessage, body: string, res: ServerResponse) => void
  ): Promise<{ baseUrl: string }> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('test server did not bind a TCP port')
    }
    const { port } = address
    closers.push(
      () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
    )
    return { baseUrl: `http://127.0.0.1:${port}` }
  }

  function sendJson(res: ServerResponse, payload: unknown): void {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload))
  }

  it('routes OpenAPI transport requests through ORCA_LARK_API_BASE_URL with a path prefix', async () => {
    const urls: string[] = []
    const server = await startServer((req, _body, res) => {
      urls.push(req.url ?? '')
      if (req.url === '/proxy/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, { code: 0, tenant_access_token: 'tok_proxy', expire: 7200 })
        return
      }
      if (req.url === '/proxy/open-apis/bot/v3/info') {
        sendJson(res, {
          code: 0,
          bot: { open_id: 'ou_proxy_bot', app_name: 'Proxy Bot', activate_status: 2 }
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    vi.stubEnv(LARK_API_BASE_URL_ENV, `${server.baseUrl}/proxy/`)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000002',
      appSecret: 'sec_test_2',
      region: 'feishu',
      sleep: async () => {}
    })
    const bot = await client.getBotInfo()

    expect(bot).toEqual({ openId: 'ou_proxy_bot', appName: 'Proxy Bot', activateStatus: 2 })
    expect(urls).toEqual([
      '/proxy/open-apis/auth/v3/tenant_access_token/internal',
      '/proxy/open-apis/bot/v3/info'
    ])
  })

  it('routes WS endpoint discovery through ORCA_LARK_WS_ENDPOINT_BASE_URL and keeps the returned URL intact', async () => {
    const urls: string[] = []
    const server = await startServer((req, _body, res) => {
      urls.push(req.url ?? '')
      sendJson(res, {
        code: 0,
        data: {
          URL: 'wss://returned-ws.invalid:443/ws?service_id=7&app_id=cli_testapp00000003',
          ClientConfig: {}
        }
      })
    })
    vi.stubEnv(LARK_WS_ENDPOINT_BASE_URL_ENV, `${server.baseUrl}/ws-prefix`)

    const result = await pullLarkWsEndpoint({
      domain: 'https://open.larksuite.com',
      appId: 'cli_testapp00000003',
      appSecret: 'sec_test_3'
    })

    expect(urls).toEqual(['/ws-prefix/callback/ws/endpoint'])
    expect(result).toMatchObject({
      ok: true,
      url: 'wss://returned-ws.invalid:443/ws?service_id=7&app_id=cli_testapp00000003',
      serviceId: 7
    })
  })
})
