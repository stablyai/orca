import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn, wslHome } = vi.hoisted(() => ({
  httpFetch: vi.fn(),
  spawn: vi.fn(),
  wslHome: '\\\\wsl.localhost\\Ubuntu\\home\\qa\\.codex'
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    access: (path: string) =>
      path === join(wslHome, 'auth.json') ? Promise.resolve() : fs.access(path),
    readFile: (path: string, encoding: BufferEncoding) =>
      path === join(wslHome, 'auth.json')
        ? Promise.resolve('{"tokens":{"access_token":"qa-token","account_id":"acct"}}')
        : fs.readFile(path, encoding)
  }
})
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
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

import { CodexAccountIdentity } from '../../../codex-accounts/credentials/codex-account-identity'
import { setDefaultProxySessionResolver } from '../../../network/electron-default-proxy-session'
import { consumeCodexRateLimitResetCredit, fetchCodexRateLimits } from './codex-fetcher'
import { readCodexRateLimitsViaRpc } from './codex-rpc-rate-limit-probe'
import {
  chatgptAuth,
  CODEX_PROXY_ENV_KEYS,
  createCodexTestHomeTracker,
  createFakeAppServerChild,
  failingUsageRpcChild,
  usageRpcChild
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
})

function keyringHome(store: string) {
  const root = homeWithAuth('{}')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  const home = join(root, store === 'auto' ? 'custom-home' : '.codex')
  mkdirSync(home)
  writeFileSync(join(home, 'config.toml'), `cli_auth_credentials_store = "${store}"`)
  vi.stubEnv('CODEX_HOME', home)
  vi.stubEnv('OPENAI_API_KEY', '')
  return home
}

it('never treats a nested Orca managed home as the system keyring', async () => {
  const home = keyringHome('auto')
  vi.stubEnv('ORCA_CODEX_HOME', home)
  spawn.mockImplementation(() => usageRpcChild(37))
  const identity = new CodexAccountIdentity((path) => path)
  expect(await identity.resolveSystemDefault(false)).toMatchObject({ authKind: 'none' })
  expect((await fetchCodexRateLimits({ codexHomePath: home })).status).toBe('unavailable')
  expect((await fetchCodexRateLimits()).status).toBe('unavailable')
})

it('does not infer sign-out from a config it cannot read', async () => {
  const config = join(keyringHome('auto'), 'config.toml')
  const identity = new CodexAccountIdentity((path) => path)
  writeFileSync(config, 'cli_auth_credentials_store = "auto')
  expect(await identity.resolveSystemDefault(false)).toBeUndefined()
  expect(await fetchCodexRateLimits()).toMatchObject({
    status: 'error',
    error: 'Codex sign-in status is unavailable'
  })
  unlinkSync(config)
  expect(await identity.resolveSystemDefault(false)).toMatchObject({ authKind: 'none' })
  expect((await fetchCodexRateLimits()).status).toBe('unavailable')
})

it('distinguishes a failed keyring probe from a confirmed sign-out', async () => {
  keyringHome('keyring')
  const identity = new CodexAccountIdentity((path) => path)
  spawn.mockImplementationOnce(() => {
    throw new Error('Codex unavailable')
  })
  expect(await identity.resolveSystemDefault(false)).toBeUndefined()
  spawn.mockImplementationOnce(() =>
    createFakeAppServerChild((request, emit) => {
      if (request.method === 'initialize' || request.method === 'account/read') {
        emit(
          JSON.stringify({ id: request.id, result: { account: null, requiresOpenaiAuth: true } })
        )
      }
    })
  )
  expect(await identity.resolveSystemDefault(false)).toMatchObject({
    hasAuth: false,
    authKind: 'none'
  })
})

it.each(['auto', 'keyring'])(
  'reads a fileless %s login only for the host system default',
  async (store) => {
    const home = keyringHome(store)
    spawn
      .mockImplementationOnce(() =>
        createFakeAppServerChild((request, emit) => {
          if (request.method === 'initialize') {
            emit(JSON.stringify({ id: request.id, result: {} }))
          } else if (request.method === 'account/read') {
            emit(JSON.stringify({ id: request.id, result: { account: { type: 'chatgpt' } } }))
          }
        })
      )
      .mockImplementation(() => usageRpcChild(37))
    const identity = new CodexAccountIdentity((path) => path)
    expect(await identity.resolveSystemDefault(false)).toMatchObject({
      hasAuth: true,
      authKind: 'oauth'
    })
    expect((await fetchCodexRateLimits({ codexHomePath: home })).session?.usedPercent).toBe(37)
    vi.stubEnv('CODEX_HOME', join(home, 'other'))
    expect((await fetchCodexRateLimits({ codexHomePath: home })).status).toBe('unavailable')
  }
)

it('reads WSL usage over HTTP with Orca headers without starting app-server', async () => {
  const realPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    spawn.mockImplementation(() => usageRpcChild(99))
    httpFetch
      .mockResolvedValueOnce(
        Response.json({
          plan_type: 'plus',
          rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } }
        })
      )
      .mockResolvedValueOnce(Response.json({ available_count: 0 }))

    const result = await fetchCodexRateLimits({ codexHomePath: wslHome })

    expect(spawn).not.toHaveBeenCalled()
    expect(result.session?.usedPercent).toBe(37)
    expect(result.rateLimitResetCredits?.availableCount).toBe(0)
    expect(httpFetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/backend-api/wham/usage',
      '/backend-api/wham/rate-limit-reset-credits'
    ])
    for (const [, request] of httpFetch.mock.calls) {
      const headers = new Headers(request.headers)
      expect(headers.get('user-agent')).toBe('Orca')
      expect(headers.get('originator')).toBe('orca')
    }
  } finally {
    Object.defineProperty(process, 'platform', { value: realPlatform })
  }
})

it.each([
  ['fresh', NOW_SECONDS + 3600, 1],
  ['expired', NOW_SECONDS - 60, 0]
])(
  'keeps the existing freshness guard for a custom System-default backend with a %s token',
  async (_label, expiry, childCount) => {
    const home = homeWithAuth(chatgptAuth(expiry))
    writeFileSync(join(home, 'config.toml'), 'chatgpt_base_url = "https://codex.example.test/api"')
    spawn.mockImplementation(() => usageRpcChild(44))

    const result = await fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: true })

    expect(spawn).toHaveBeenCalledTimes(childCount)
    expect(httpFetch).not.toHaveBeenCalled()
    if (childCount) {
      expect(result.session?.usedPercent).toBe(44)
    } else {
      expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
    }
  }
)

it('re-checks unselected System-default token freshness before PAC failover attempt 2 and falls back to HTTP without spawning again', async () => {
  for (const key of CODEX_PROXY_ENV_KEYS) {
    vi.stubEnv(key, '')
  }
  const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
  writeFileSync(join(home, 'config.toml'), 'chatgpt_base_url = "https://codex.example.test/api"')
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'PROXY 127.0.0.1:7898; DIRECT',
    setProxy: async () => {}
  }))

  let spawns = 0
  spawn.mockImplementation(() => {
    spawns += 1
    // Token enters Codex's proactive refresh window (still unexpired for read-only HTTP) before attempt 2.
    writeFileSync(join(home, 'auth.json'), chatgptAuth(NOW_SECONDS + 30))
    return failingUsageRpcChild('tcp connect error: connection refused')
  })
  httpFetch
    .mockResolvedValueOnce(
      Response.json({
        plan_type: 'plus',
        rate_limit: { primary_window: { used_percent: 61, limit_window_seconds: 18_000 } }
      })
    )
    .mockResolvedValueOnce(Response.json({ available_count: 0 }))

  const result = await fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: true })

  expect(spawns).toBe(1)
  expect(result.status).toBe('ok')
  expect(result.session?.usedPercent).toBe(61)
})

describe('Codex app-server usage cancellation', () => {
  it('terminates child cleanly without TDZ error when signal is already aborted on RPC entry', async () => {
    const controller = new AbortController()
    controller.abort()
    const terminate = vi.fn(async () => {})
    const child = createFakeAppServerChild(() => {})
    const result = await readCodexRateLimitsViaRpc({
      child,
      codexCommand: 'codex',
      initTimeoutMs: 5_000,
      rpcTimeoutMs: 5_000,
      fetchOptions: { signal: controller.signal },
      terminate
    })
    expect(result.error).toBe('Rate-limit fetch aborted')
    expect(terminate).toHaveBeenCalledTimes(1)
  })
})

describe('Codex reset credit redemption via app-server first', () => {
  it.each(['reset', 'nothingToReset', 'noCredit', 'alreadyRedeemed'] as const)(
    'sends account/rateLimitResetCredit/consume via app-server first and maps %s',
    async (outcome) => {
      const seenParams: unknown[] = []
      spawn.mockImplementation(() =>
        createFakeAppServerChild((req, emitStdout) => {
          if (req.method === 'initialize') {
            emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
          } else if (req.method === 'account/rateLimitResetCredit/consume') {
            seenParams.push(req.params)
            emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { outcome } }))
          }
        })
      )
      const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
      const actual = await consumeCodexRateLimitResetCredit({
        codexHomePath: home,
        idempotencyKey: 'key-123'
      })
      expect(actual).toBe(outcome)
      expect(seenParams).toEqual([{ idempotencyKey: 'key-123' }])
      expect(httpFetch).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['-32601 Method not found', -32601, 'Method not found'],
    [
      '-32600 unknown variant (Codex serde refusal)',
      -32600,
      'Invalid request: unknown variant `account/rateLimitResetCredit/consume`, expected one of `account/read`'
    ]
  ])(
    'falls back to honest-client HTTP when an older Codex CLI returns %s',
    async (_, code, message) => {
      spawn.mockImplementation(() =>
        createFakeAppServerChild((req, emitStdout) => {
          if (req.method === 'initialize') {
            emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
          } else if (req.method === 'account/rateLimitResetCredit/consume') {
            emitStdout(
              JSON.stringify({
                jsonrpc: '2.0',
                id: req.id,
                error: { code, message }
              })
            )
          }
        })
      )
      httpFetch.mockResolvedValue(new Response(JSON.stringify({ code: 'reset' }), { status: 200 }))
      const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
      const actual = await consumeCodexRateLimitResetCredit({
        codexHomePath: home,
        idempotencyKey: 'key-old-cli'
      })
      expect(actual).toBe('reset')
      expect(httpFetch).toHaveBeenCalledTimes(1)
      const headers = new Headers(httpFetch.mock.calls[0]?.[1]?.headers)
      expect(headers.get('user-agent')).toBe('Orca')
      expect(headers.get('originator')).toBe('orca')
    }
  )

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
