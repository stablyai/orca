import type * as FsPromises from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, httpClientState, spawn, wslHome } = vi.hoisted(() => {
  const httpFetch = vi.fn()
  const httpClientState: {
    client: {
      fetch: typeof httpFetch
      appliesConfiguredProxy?: boolean
      fetchThroughProxy?: (
        proxy: { httpProxyUrl: string; httpProxyBypassRules: string },
        url: string,
        init?: RequestInit
      ) => Promise<Response>
    }
  } = { client: { fetch: httpFetch } }
  return {
    httpFetch,
    httpClientState,
    spawn: vi.fn(),
    wslHome: '\\\\wsl.localhost\\Ubuntu\\home\\qa\\.codex'
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    // The host's own Codex config must not route these reads.
    stat: (path: string) =>
      /^\/etc\/codex\/|[\\/]OpenAI[\\/]Codex[\\/]/.test(path)
        ? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
        : fs.stat(path),
    access: (path: string) =>
      path === join(wslHome, 'auth.json') ? Promise.resolve() : fs.access(path),
    readFile: (path: string, encoding: BufferEncoding) =>
      path === join(wslHome, 'auth.json')
        ? Promise.resolve('{"tokens":{"access_token":"qa-token","account_id":"acct"}}')
        : fs.readFile(path, encoding)
  }
})
vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => httpClientState.client
}))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => null
}))
vi.mock(import('../../../codex/history/index/codex-state-db-off-main'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    readCodexStateDbBackfillPendingStateOffMain: async (home: string) =>
      home === wslHome ? 'not-pending' : actual.readCodexStateDbBackfillPendingStateOffMain(home)
  }
})

import { setDefaultProxySessionResolver } from '../../../network/electron-default-proxy-session'
import { consumeCodexRateLimitResetCredit, fetchCodexRateLimits } from './codex-fetcher'
import { clearCodexPacProxyFailure } from './codex-rpc-proxy-env'
import {
  CODEX_PROXY_ENV_KEYS,
  chatgptAuth,
  createCodexTestHomeTracker,
  createFakeAppServerChild
} from './codex-app-server-usage.test-fixture'

const { homeWithAuth, cleanup } = createCodexTestHomeTracker('codex-appserver-')
afterAll(cleanup)

const NOW_SECONDS = 1_800_000_000
const NOW_MS = NOW_SECONDS * 1000

afterEach(() => {
  setDefaultProxySessionResolver(null)
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW_MS)
  spawn.mockReset()
  httpFetch.mockReset()
  httpClientState.client = { fetch: httpFetch }
})

describe('Codex reset credit redemption via app-server first', () => {
  it('does not fall back to HTTP on -32603 runtime errors even if message mentions unknown method', async () => {
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimitResetCredit/consume') {
          emitStdout(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              error: { code: -32603, message: 'internal failure: unknown method upstream' }
            })
          )
        }
      })
    )
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    await expect(
      consumeCodexRateLimitResetCredit({ codexHomePath: home, idempotencyKey: 'key-runtime-err' })
    ).rejects.toThrow('Codex reset failed: internal failure: unknown method upstream')
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('rejects without HTTP fallback and releases the home lock when app-server exits mid-request', async () => {
    let call = 0
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout, emitClose) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimitResetCredit/consume') {
          call += 1
          if (call === 1) {
            emitClose(1, null)
          } else {
            emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { outcome: 'reset' } }))
          }
        }
      })
    )
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    await expect(
      consumeCodexRateLimitResetCredit({ codexHomePath: home, idempotencyKey: 'key-crash' })
    ).rejects.toThrow('Codex RPC process exited (exit code 1)')
    expect(httpFetch).not.toHaveBeenCalled()
    await expect(
      consumeCodexRateLimitResetCredit({ codexHomePath: home, idempotencyKey: 'key-crash' })
    ).resolves.toBe('reset')
  })

  it('routes reset RPC through system proxy settings and fails over PAC proxy connect errors with the same idempotencyKey', async () => {
    for (const key of CODEX_PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'PROXY 127.0.0.1:7899; DIRECT',
      setProxy: async () => {}
    }))
    const seenEnvs: Record<string, string | undefined>[] = []
    const seenParams: unknown[] = []
    spawn.mockImplementation((options: { env: Record<string, string | undefined> }) => {
      seenEnvs.push(options.env)
      const attempt = seenEnvs.length
      return createFakeAppServerChild((req, emitStdout) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimitResetCredit/consume') {
          seenParams.push(req.params)
          if (attempt === 1) {
            emitStdout(
              JSON.stringify({
                jsonrpc: '2.0',
                id: req.id,
                error: { code: -32603, message: 'tcp connect error: connection refused' }
              })
            )
          } else {
            emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { outcome: 'reset' } }))
          }
        }
      })
    })
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    let actual: string
    try {
      actual = await consumeCodexRateLimitResetCredit({
        codexHomePath: home,
        idempotencyKey: 'key-pac-failover'
      })
    } finally {
      clearCodexPacProxyFailure('http://127.0.0.1:7899')
    }
    expect(actual).toBe('reset')
    expect(seenEnvs).toHaveLength(2)
    expect(seenEnvs[0]?.HTTPS_PROXY).toBe('http://127.0.0.1:7899')
    expect(seenEnvs[0]?.HTTP_PROXY).toBe('http://127.0.0.1:7899')
    expect(seenEnvs[1]?.HTTPS_PROXY || '').toBe('')
    expect(seenParams).toEqual([
      { idempotencyKey: 'key-pac-failover' },
      { idempotencyKey: 'key-pac-failover' }
    ])
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('routes headless -32601 HTTP fallback through fetchThroughProxy and fails closed when unavailable', async () => {
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimitResetCredit/consume') {
          emitStdout(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              error: { code: -32601, message: 'Method not found' }
            })
          )
        }
      })
    )
    const proxy = { httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: 'localhost' }
    const fetchThroughProxy = vi.fn(
      async (
        _proxy: { httpProxyUrl: string; httpProxyBypassRules: string },
        _url: string,
        _init?: RequestInit
      ) => new Response(JSON.stringify({ code: 'reset' }), { status: 200 })
    )
    httpClientState.client = {
      fetch: httpFetch,
      appliesConfiguredProxy: false,
      fetchThroughProxy
    }
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    const actual = await consumeCodexRateLimitResetCredit({
      codexHomePath: home,
      idempotencyKey: 'key-headless-proxy',
      networkProxySettings: proxy
    })
    expect(actual).toBe('reset')
    expect(fetchThroughProxy).toHaveBeenCalledTimes(1)
    expect(fetchThroughProxy.mock.calls[0]?.[0]).toEqual(proxy)
    expect(httpFetch).not.toHaveBeenCalled()

    httpClientState.client = {
      fetch: httpFetch,
      appliesConfiguredProxy: false
    }
    await expect(
      consumeCodexRateLimitResetCredit({
        codexHomePath: home,
        idempotencyKey: 'key-headless-fail-closed',
        networkProxySettings: proxy
      })
    ).rejects.toThrow(
      'Configured proxy cannot be enforced for Codex backend requests on this host.'
    )
    expect(httpFetch).not.toHaveBeenCalled()
  })
})

it('never sends a login unattended when its config names another endpoint', async () => {
  httpFetch.mockReset().mockResolvedValue(new Response('{}', { status: 500 }))
  spawn.mockReset()
  const read = async (config: string) => {
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    writeFileSync(join(home, 'config.toml'), config)
    await fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: 'plain' })
    return httpFetch.mock.calls.length
  }
  expect(await read('chatgpt_base_url = "https://gateway.example.test/api"')).toBe(0)
  expect(await read('')).toBe(1)
  expect(spawn).not.toHaveBeenCalled()
})
