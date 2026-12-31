import type * as FsPromises from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, proxiedFetch, spawn, wslHome } = vi.hoisted(() => ({
  httpFetch: vi.fn(),
  proxiedFetch: vi.fn(),
  spawn: vi.fn(),
  wslHome: '\\\\wsl.localhost\\Ubuntu\\home\\qa\\.codex'
}))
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
  getMainHttpClient: () => ({ fetch: httpFetch, fetchThroughProxy: proxiedFetch })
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
import {
  chatgptAuth,
  createCodexTestHomeTracker,
  createFakeAppServerChild,
  failingUsageRpcChild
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
  proxiedFetch.mockReset()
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

it.each([
  {
    name: 'usage read',
    agentProxy: 'http://127.0.0.1:7890',
    requestProxy: 'http://127.0.0.1:7890',
    send: (options: { codexHomePath: string; networkProxySettings: object }) =>
      fetchCodexRateLimits(options)
  },
  {
    name: 'usage read over socks5h',
    agentProxy: 'socks5h://127.0.0.1:7890',
    requestProxy: 'socks5://127.0.0.1:7890',
    send: (options: { codexHomePath: string; networkProxySettings: object }) =>
      fetchCodexRateLimits(options)
  },
  {
    name: 'reset redemption',
    agentProxy: 'http://127.0.0.1:7890',
    requestProxy: 'http://127.0.0.1:7890',
    send: (options: { codexHomePath: string; networkProxySettings: object }) =>
      consumeCodexRateLimitResetCredit({ ...options, idempotencyKey: 'key-agent-proxy' }).catch(
        () => null
      )
  }
])(
  'never sends a login past the Codex agent proxy when it is down: $name',
  async ({ agentProxy, requestProxy, send }) => {
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout) => {
        emitStdout(
          JSON.stringify(
            req.method === 'initialize'
              ? { id: req.id, result: {} }
              : { id: req.id, error: { code: -32601, message: 'Method not found' } }
          )
        )
      })
    )
    proxiedFetch.mockRejectedValue(new TypeError('net::ERR_PROXY_CONNECTION_FAILED'))
    await send({
      codexHomePath: homeWithAuth(chatgptAuth(NOW_SECONDS + 3600)),
      networkProxySettings: {
        httpProxyUrl: 'http://app-wide.test:8080',
        agentDefaultEnv: {
          codex: {
            HTTPS_PROXY: agentProxy,
            NO_PROXY: 'localhost,127.0.0.1',
            CODEX_CA_CERTIFICATE: '~/agent-ca.pem'
          }
        }
      }
    })
    expect(spawn.mock.calls[0]?.[0].env).toMatchObject({
      HTTPS_PROXY: agentProxy,
      https_proxy: agentProxy,
      CODEX_CA_CERTIFICATE: `${homedir()}/agent-ca.pem`
    })
    expect(proxiedFetch.mock.calls[0]?.[0]).toEqual({
      httpProxyUrl: requestProxy,
      httpProxyBypassRules: 'localhost;127.0.0.1'
    })
    expect(httpFetch).not.toHaveBeenCalled()
  }
)

it('marks an app-server 429 usage reply as rate-limited with short copy when direct HTTP gives nothing', async () => {
  httpFetch.mockResolvedValue(new Response('{}', { status: 500 }))
  const readRpcError = async (message: string) => {
    spawn.mockImplementationOnce(() => failingUsageRpcChild(message))
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    return fetchCodexRateLimits({ codexHomePath: home })
  }

  const upstream429 = await readRpcError(
    'failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 429 Too Many Requests; content-type=application/json; body={"detail":"slow down"}'
  )
  expect(upstream429).toMatchObject({
    status: 'error',
    error: 'Codex usage is temporarily rate limited.',
    usageMetadata: { failureKind: 'rate-limited' }
  })

  const gateway429 = await readRpcError('Gateway usage request failed (HTTP 429)')
  expect(gateway429).toMatchObject({
    status: 'error',
    error: 'Codex usage is temporarily rate limited.',
    usageMetadata: { failureKind: 'rate-limited' }
  })

  const bodyMentions429 = await readRpcError(
    'failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 500 Internal Server Error; content-type=text/plain; body=upstream 429'
  )
  expect(bodyMentions429.usageMetadata?.failureKind).toBeUndefined()
  expect(bodyMentions429.error).toContain('500 Internal Server Error')
})
