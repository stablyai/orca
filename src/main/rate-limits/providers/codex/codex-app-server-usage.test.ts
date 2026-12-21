import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as environment from '../../../../shared/app-lifecycle/app-environment'
import { RateLimitService } from '../../service/rate-limit-service'
import { codexReadingDenials } from '../../../codex/structured/catalog/codex-refill-events'
import { retireCodexAuthForHome } from '../../../codex/structured/launch/codex-auth-retirement'
import { readCodexLogin } from '../../../codex/structured/launch/codex-refill-login'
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

it('retains the same-pool weekly refusal when the supplemental read is throttled without a deadline', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'codex-denial-'))
  using _env = vi.spyOn(environment, 'getAppEnvironment').mockReturnValue({
    ...environment.getAppEnvironment(),
    getPath: () => root.path
  })
  const accountId = 'fixture'
  const home = join(root.path, 'codex-accounts', accountId, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.orca-managed-home'), accountId)
  const profile = Buffer.from(JSON.stringify({ email: 'fixture@example.test' })).toString(
    'base64url'
  )
  const login = JSON.parse(chatgptAuth(NOW_SECONDS + 3600))
  login.tokens.id_token = `fixture.${profile}.test`
  writeFileSync(join(home, 'auth.json'), JSON.stringify(login))
  const open = () => {
    const service = new RateLimitService()
    service.setCodexHomePathResolver(() => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount: { accountId, runtime: 'host', wslDistro: null }
    }))
    return service
  }
  const weekly = { usedPercent: 100, windowDurationMins: 10079, resetsAt: NOW_SECONDS + 86400 }
  spawn.mockImplementation(() =>
    createFakeAppServerChild((request, emit) => {
      const result =
        request.method === 'initialize'
          ? {}
          : {
              rateLimits: {
                limitId: 'other',
                primary: null,
                secondary: { ...weekly, usedPercent: 1 }
              },
              rateLimitsByLimitId: { codex: { limitId: 'codex', secondary: weekly } },
              rateLimitResetCredits: { availableCount: 0 }
            }
      emit(JSON.stringify({ id: request.id, result }))
    })
  )
  httpFetch.mockImplementation(async () => new Response(null, { status: 429 }))
  let service = open()
  try {
    await service.refreshCodexForTarget(undefined, true)
    expect(service.usageReading('codex')?.usageMetadata?.failureKind).toBe('rate-limited')
    const subject = await readCodexLogin(home, accountId)
    expect(codexReadingDenials(subject!, NOW_MS)?.get(10080)).toMatchObject({
      at: NOW_MS,
      resetsAt: 1800086400000
    })
    service.stop()
    retireCodexAuthForHome(home)
    weekly.usedPercent = 1
    vi.setSystemTime(NOW_MS + 300_000)
    service = open()
    await service.refreshCodexForTarget(undefined, true)
    const reopened = await readCodexLogin(home, accountId)
    expect(reopened).not.toBe(subject)
    expect(codexReadingDenials(reopened!, Date.now())?.get(10080)?.at).toBe(NOW_MS)
  } finally {
    service.stop()
  }
})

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
