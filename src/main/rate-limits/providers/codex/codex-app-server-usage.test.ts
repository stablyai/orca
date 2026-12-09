import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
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

import { consumeCodexRateLimitResetCredit, fetchCodexRateLimits } from './codex-fetcher'
import { readCodexRateLimitsViaRpc } from './codex-rpc-rate-limit-probe'

const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

function homeWithAuth(contents: string): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-appserver-'))
  homes.push(home)
  writeFileSync(join(home, 'auth.json'), contents)
  return home
}

function chatgptAuth(expSeconds: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')
  return JSON.stringify({
    tokens: { access_token: `e30.${payload}.sig`, account_id: 'acct' }
  })
}

type FakeHandler = (
  request: { id?: number; method: string; params?: unknown },
  emitStdout: (line: string) => void,
  emitClose: (code: number | null, signal: NodeJS.Signals | null) => void
) => void

function parseRpcRequest(line: string): { id?: number; method: string; params?: unknown } {
  const parsed: unknown = JSON.parse(line)
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('Expected JSON-RPC request object')
  }
  const id = 'id' in parsed && typeof parsed.id === 'number' ? parsed.id : undefined
  const method = 'method' in parsed && typeof parsed.method === 'string' ? parsed.method : ''
  const params = 'params' in parsed ? parsed.params : undefined
  return {
    ...(id !== undefined ? { id } : {}),
    method,
    params
  }
}

function createFakeAppServerChild(handler: FakeHandler) {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  let exitCode: number | null = null
  const emitStdout = (line: string) => stdout.emit('data', Buffer.from(`${line}\n`))
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    get exitCode() {
      return exitCode
    },
    kill: () => {
      if (exitCode === null) {
        queueMicrotask(() => emitClose(0, null))
      }
      return true
    },
    stdin: Object.assign(new EventEmitter(), {
      write: (data: string) => {
        for (const line of data.split('\n')) {
          if (!line.trim()) {
            continue
          }
          const message = parseRpcRequest(line)
          queueMicrotask(() => handler(message, emitStdout, emitClose))
        }
        return true
      }
    })
  })
  const emitClose = (code: number | null, signal: NodeJS.Signals | null) => {
    exitCode = code
    child.emit('close', code, signal)
  }
  return child
}

const NOW_SECONDS = 1_800_000_000
const NOW_MS = NOW_SECONDS * 1000

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW_MS)
  spawn.mockReset()
  httpFetch.mockReset()
})

function usageRpcChild(usedPercent: number) {
  return createFakeAppServerChild((request, emitStdout) => {
    if (request.method === 'initialize') {
      emitStdout(JSON.stringify({ id: request.id, result: {} }))
    } else if (request.method === 'account/rateLimits/read') {
      emitStdout(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            rateLimits: { planType: 'plus', primary: { usedPercent, windowDurationMins: 300 } },
            rateLimitResetCredits: { availableCount: 0 }
          }
        })
      )
    }
  })
}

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
