import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  LARK_API_BASE_URL_ENV,
  LARK_WS_ENDPOINT_BASE_URL_ENV,
  LarkEndpointOverrideError
} from './lark-endpoint-overrides'
import { reportLarkConnectError } from './lark-probe-error'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { LarkWsManager } from './lark-ws-manager'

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
})
