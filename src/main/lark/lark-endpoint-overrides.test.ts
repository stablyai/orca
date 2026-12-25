import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import { setMainHttpClient } from '../network/http-client'
import { LarkCredentialStore } from './lark-credential-store'
import {
  LARK_API_BASE_URL_ENV,
  LARK_WS_ENDPOINT_BASE_URL_ENV,
  LarkEndpointOverrideError,
  resolveLarkApiBaseUrl,
  resolveLarkWsEndpointBaseUrl,
  validateLarkBaseUrlOverride
} from './lark-endpoint-overrides'
import { LarkHostService } from './lark-host-service'
import { reportLarkConnectError } from './lark-probe-error'
import { LarkRestClient } from './lark-rest-client'
import { saveAndConnectLarkApp, startLarkQrSession, toLarkAppStatus } from './lark-setup-service'
import { LarkStateStore } from './lark-state-store'
import { LarkWsManager } from './lark-ws-manager'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const APP_ID = 'cli_a1b2c3d4e5f60099'
const APP_SECRET = 'sec_test_secret'

const INVALID_OVERRIDES = [
  '   \t\n ',
  'not-a-url',
  'https:gateway.example.com',
  'https:///gateway.example.com',
  'https://gateway.ex\tample.com/proxy',
  'https://gateway.example.com/pro xy',
  'wss://gateway.example.com/ws',
  'https://user:topsecret@gateway.example.com',
  'https://@gateway.example.com',
  'https://gateway.example.com/proxy?key=leakme',
  'https://gateway.example.com/proxy#frag'
]

async function startServer(onReq: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => onReq(req, res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  const { port } = address satisfies AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())))
  }
}

describe('Lark base URL overrides', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    setMainHttpClient(null)
    delete process.env[LARK_API_BASE_URL_ENV]
    delete process.env[LARK_WS_ENDPOINT_BASE_URL_ENV]
    for (const fn of cleanups.splice(0).toReversed()) {
      await fn()
    }
  })

  it('normalizes URLs, keeps defaults when unset, falls back WS to API, and lets explicit overrides win', () => {
    expect(
      validateLarkBaseUrlOverride(
        '  http://gateway.example.com:8080/proxy//tenant/  ',
        LARK_API_BASE_URL_ENV
      )
    ).toBe('http://gateway.example.com:8080/proxy//tenant')
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', undefined, {})).toBe(
      'https://open.feishu.cn'
    )
    expect(
      resolveLarkApiBaseUrl('https://open.larksuite.com', undefined, {
        [LARK_API_BASE_URL_ENV]: ''
      })
    ).toBe('https://open.larksuite.com')
    const apiEnv = { [LARK_API_BASE_URL_ENV]: 'https://api.example.com/proxy/' }
    expect(resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', undefined, apiEnv)).toBe(
      'https://api.example.com/proxy'
    )
    const bothEnv = { ...apiEnv, [LARK_WS_ENDPOINT_BASE_URL_ENV]: 'https://ws.example.com/ws/' }
    expect(resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', undefined, bothEnv)).toBe(
      'https://ws.example.com/ws'
    )
    const badEnv = { [LARK_API_BASE_URL_ENV]: 'bad', [LARK_WS_ENDPOINT_BASE_URL_ENV]: '   ' }
    expect(resolveLarkApiBaseUrl('https://open.feishu.cn', 'https://open.feishu.cn/', badEnv)).toBe(
      'https://open.feishu.cn'
    )
    expect(
      resolveLarkWsEndpointBaseUrl('https://open.feishu.cn', 'https://open.feishu.cn/', badEnv)
    ).toBe('https://open.feishu.cn')
  })

  it('fails closed on invalid overrides without sending requests or leaking values', async () => {
    const fetchSpy = vi.fn<typeof fetch>()
    const mainFetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
    setMainHttpClient({ fetch: mainFetchSpy, proxySession: () => null })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const store = new LarkStateStore(':memory:')
    const manager = new LarkWsManager({ stateStore: store, isEnabled: () => true, handlers: {} })
    cleanups.push(
      () => store.close(),
      () => manager.disconnectAll()
    )

    for (const bad of INVALID_OVERRIDES) {
      process.env[LARK_API_BASE_URL_ENV] = bad
      delete process.env[LARK_WS_ENDPOINT_BASE_URL_ENV]
      const makeRest = () =>
        new LarkRestClient({
          appId: APP_ID,
          appSecret: APP_SECRET,
          region: 'feishu',
          fetchImpl: fetchSpy
        })
      expect(makeRest).toThrow(LarkEndpointOverrideError)
      try {
        makeRest()
      } catch (err) {
        const msg = err instanceof Error ? err.message : ''
        expect(msg).toContain(LARK_API_BASE_URL_ENV)
        expect(msg).not.toContain('topsecret')
        expect(msg).not.toContain('leakme')
      }
      process.env[LARK_API_BASE_URL_ENV] = 'https://gateway.example.com/api'
      process.env[LARK_WS_ENDPOINT_BASE_URL_ENV] = bad
      await expect(
        manager.connectApp({ appId: APP_ID, appSecret: APP_SECRET, region: 'feishu' })
      ).rejects.toThrow(LARK_WS_ENDPOINT_BASE_URL_ENV)
    }

    const reported = reportLarkConnectError(
      'feishu',
      new LarkEndpointOverrideError(`Invalid ${LARK_API_BASE_URL_ENV}: bad`),
      APP_SECRET
    )
    expect(reported).toEqual({
      ok: false,
      error: 'invalid_endpoint_setting',
      detail: `Invalid ${LARK_API_BASE_URL_ENV}: bad`
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mainFetchSpy).not.toHaveBeenCalled()
  })

  it('routes REST calls and WS discovery through overrides with path prefixes', async () => {
    const hits: string[] = []
    const server = await startServer((req, res) => {
      hits.push(req.url ?? '')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      const body = req.url?.includes('tenant_access_token')
        ? { code: 0, tenant_access_token: 'tok_1', expire: 7200 }
        : req.url?.includes('/callback/ws/endpoint')
          ? { code: 1000040345, msg: 'stop' }
          : { code: 0, bot: { open_id: 'ou_1', app_name: 'Proxy', activate_status: 2 } }
      res.end(JSON.stringify(body))
    })
    const store = new LarkStateStore(':memory:')
    const manager = new LarkWsManager({ stateStore: store, isEnabled: () => true, handlers: {} })
    cleanups.push(
      server.close,
      () => store.close(),
      () => manager.disconnectAll()
    )

    process.env[LARK_API_BASE_URL_ENV] = `  ${server.baseUrl}/proxy/  `
    process.env[LARK_WS_ENDPOINT_BASE_URL_ENV] = `${server.baseUrl}/ws/`
    const client = new LarkRestClient({ appId: APP_ID, appSecret: APP_SECRET, region: 'feishu' })
    await client.getBotInfo()
    await client.authedGet('open-apis/bot/v3/info')
    await manager.connectApp({ appId: APP_ID, appSecret: APP_SECRET, region: 'feishu' })
    await vi.waitFor(() => expect(hits).toContain('/ws/callback/ws/endpoint'))
    expect(hits).toEqual([
      '/proxy/open-apis/auth/v3/tenant_access_token/internal',
      '/proxy/open-apis/bot/v3/info',
      '/proxy/open-apis/bot/v3/info',
      '/ws/callback/ws/endpoint'
    ])
    expect(manager.getConnectionHistory(APP_ID)[0]?.detail).toBe(`${server.baseUrl}/ws`)
  })

  it.each([
    {
      label: 'invalid ORCA_LARK_API_BASE_URL (WS unset)',
      envName: LARK_API_BASE_URL_ENV,
      env: { [LARK_API_BASE_URL_ENV]: '   ' }
    },
    {
      label: 'invalid ORCA_LARK_WS_ENDPOINT_BASE_URL (API unset)',
      envName: LARK_WS_ENDPOINT_BASE_URL_ENV,
      env: { [LARK_WS_ENDPOINT_BASE_URL_ENV]: 'wss://ws.example.com/ws' }
    }
  ])(
    'refuses the whole app in LarkHostService and setup probe on $label',
    async ({ envName, env }) => {
      vi.useFakeTimers()
      const mainFetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
      setMainHttpClient({ fetch: mainFetchSpy, proxySession: () => null })
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const prevSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
      setSecretStore({
        isEncryptionAvailable: () => true,
        describeProtectionGap: () => null,
        encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
        decryptString: (ciphertext) => ciphertext.toString('utf-8')
      })
      const tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-override-'))
      const credStore = new LarkCredentialStore(join(tmpDir, 'creds.json'))
      const stateStore = new LarkStateStore(':memory:')
      const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
      await credStore.saveApp({
        appId: APP_ID,
        appSecret: APP_SECRET,
        region: 'feishu',
        botId: bot.id
      })
      const host = new LarkHostService({
        userDataPath: tmpDir,
        credentialStore: credStore,
        stateStore,
        getBots: () => [bot],
        seam: () => null,
        host: () => ({}),
        isEnabled: () => true,
        connectRetryBaseMs: 50
      })
      cleanups.push(
        () => {
          vi.useRealTimers()
        },
        () => host.stop(),
        () => stateStore.close(),
        () => rmSync(tmpDir, { recursive: true, force: true }),
        () => {
          if (prevSecretStore) {
            Object.defineProperty(globalThis, SECRET_STORE_SLOT, prevSecretStore)
          } else {
            Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
          }
        }
      )

      Object.assign(process.env, env)
      const connectAppSpy = vi.spyOn(host, 'connectApp')
      await host.start()
      await vi.advanceTimersByTimeAsync(60_000)

      expect(connectAppSpy).toHaveBeenCalledTimes(1)
      expect(host.getRestClient(APP_ID)).toBeNull()
      expect(mainFetchSpy).not.toHaveBeenCalled()

      const states = await host.listAppStates()
      expect(states).toHaveLength(1)
      const status = toLarkAppStatus(states[0]!)
      expect(status.wsState).toBe('failed')
      expect(status.wsFailureReason).toBe('config_error')
      expect(status.wsFailureDetail).toContain(envName)
      expect(states[0]!.wsHistory[0]?.detail).toContain(envName)

      await expect(
        saveAndConnectLarkApp(host, async () => undefined, {
          botId: bot.id,
          appId: APP_ID,
          appSecret: APP_SECRET,
          region: 'feishu'
        })
      ).rejects.toThrow(envName)
      // Refused before registration, which would create an app nobody can save.
      expect(await startLarkQrSession(bot, 'feishu')).toEqual({
        ok: false,
        error: 'invalid_endpoint_setting',
        detail: expect.stringContaining(envName)
      })
      expect(mainFetchSpy).not.toHaveBeenCalled()
    }
  )
})
