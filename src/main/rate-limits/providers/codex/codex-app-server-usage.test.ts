import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn, blockedWslDistro, readWslAuth, readWslConfig, wslHome } = vi.hoisted(
  () => ({
    httpFetch: vi.fn(),
    spawn: vi.fn(),
    blockedWslDistro: vi.fn(),
    readWslAuth: vi.fn(async () => '{"tokens":{"access_token":"qa-token","account_id":"acct"}}'),
    readWslConfig: vi.fn(),
    wslHome: '\\\\wsl.localhost\\Ubuntu\\home\\qa\\.codex'
  })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    access: (path: string) => (path.startsWith(wslHome) ? Promise.resolve() : fs.access(path)),
    readFile: (path: string, encoding: BufferEncoding) =>
      path.startsWith(wslHome) ? readWslAuth() : fs.readFile(path, encoding)
  }
})
vi.mock(
  import('../../../../shared/file-content/node-bounded-file-reader'),
  async (importOriginal) => {
    const actual = await importOriginal()
    return {
      ...actual,
      readNodeFileWithinLimit: async (
        ...args: Parameters<typeof actual.readNodeFileWithinLimit>
      ) => {
        if (!args[0].startsWith('\\\\wsl.localhost\\Ubuntu\\')) {
          return actual.readNodeFileWithinLimit(...args)
        }
        const buffer = Buffer.from(await readWslConfig(args[0]))
        return { buffer, stats: statSync(process.execPath) }
      }
    }
  }
)
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))
vi.mock(import('../../../codex/history/index/codex-state-db-off-main'), async (importOriginal) => ({
  ...(await importOriginal()),
  readCodexStateDbBackfillPendingStateOffMain: async () => 'not-pending'
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: blockedWslDistro
}))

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
      end: () => queueMicrotask(() => emitClose(0, null)),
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
const realPlatform = process.platform

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: realPlatform })
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW_MS)
  spawn.mockReset()
  httpFetch.mockReset()
  blockedWslDistro.mockReset().mockResolvedValue(null)
  readWslAuth.mockClear()
  readWslConfig
    .mockReset()
    .mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }))
})

function useFakeDeadlines(): void {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((timeoutMs) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), timeoutMs)
    return controller.signal
  })
}

function usageRpcChild(usedPercent: number, timeoutMs = 0) {
  return createFakeAppServerChild((request, emitStdout) => {
    if (request.method === 'initialize') {
      emitStdout(JSON.stringify({ id: request.id, result: {} }))
    } else if (request.method === 'account/rateLimits/read') {
      const respond = () =>
        emitStdout(
          JSON.stringify({
            id: request.id,
            result: {
              rateLimits: { planType: 'plus', primary: { usedPercent, windowDurationMins: 300 } },
              rateLimitResetCredits: { availableCount: 0 }
            }
          })
        )
      if (timeoutMs) {
        setTimeout(respond, timeoutMs)
      } else {
        respond()
      }
    }
  })
}

describe('WSL Codex usage routing', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }))

  it('returns usage before the 30-second owner deadline even if app-server initialize would hang', async () => {
    useFakeDeadlines()
    const controller = new AbortController()
    const start = Date.now()
    setTimeout(() => controller.abort(), 30_000)
    spawn.mockImplementation(() => createFakeAppServerChild(() => {}))
    const usage = Promise.withResolvers<Response>()
    const credits = Promise.withResolvers<Response>()
    httpFetch.mockReturnValueOnce(usage.promise).mockReturnValueOnce(credits.promise)

    const poll = fetchCodexRateLimits({ codexHomePath: wslHome, signal: controller.signal }).then(
      (result) => ({ result, elapsedMs: Date.now() - start })
    )
    await vi.advanceTimersByTimeAsync(2_000)
    usage.resolve(
      Response.json({
        plan_type: 'plus',
        rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } },
        credits: { has_credits: true, unlimited: false, balance: '23' }
      })
    )
    await vi.advanceTimersByTimeAsync(9_000)
    credits.resolve(Response.json({ available_count: 0 }))
    await vi.advanceTimersByTimeAsync(25_000)
    const { result, elapsedMs } = await poll
    expect(spawn).not.toHaveBeenCalled()
    expect(result.session?.usedPercent).toBe(37)
    expect(result.rateLimitResetCredits?.availableCount).toBe(0)
    expect(result.extraUsage).toMatchObject({ balance: 23, unit: 'credits', enabled: true })
    expect(elapsedMs).toBe(11_000)
    expect(httpFetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/backend-api/wham/usage',
      '/backend-api/wham/rate-limit-reset-credits'
    ])
    for (const [, request] of httpFetch.mock.calls) {
      const headers = new Headers(request.headers)
      expect(headers.get('user-agent')).toBe('Orca')
      expect(headers.get('originator')).toBe('orca')
    }
  })

  it('keeps WSL homes with a custom ChatGPT base on the guest app-server', async () => {
    readWslConfig.mockResolvedValueOnce('"chatgpt_base_url" = "https://codex.example.test/api"')
    spawn.mockImplementation(() => usageRpcChild(41))

    const result = await fetchCodexRateLimits({ codexHomePath: wslHome })

    expect(result.session?.usedPercent).toBe(41)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('bounds a stalled host GET, serves a 23-second guest read, and paces the next host attempt', async () => {
    useFakeDeadlines()
    const home = `${wslHome}\\timed`
    const start = Date.now()
    const owner = AbortSignal.timeout(30_000)
    const stalledGet = Promise.withResolvers<Response>()
    httpFetch.mockReturnValueOnce(stalledGet.promise)
    spawn
      .mockImplementationOnce(() => usageRpcChild(61, 23_000))
      .mockImplementation(() => usageRpcChild(62))

    const firstPoll = fetchCodexRateLimits({ codexHomePath: home, signal: owner }).then(
      (reading) => ({ reading, elapsed: Date.now() - start })
    )
    await vi.advanceTimersByTimeAsync(30_000)
    const first = await firstPoll
    expect(first.reading.session?.usedPercent).toBe(61)
    expect(first.elapsed).toBe(26_000)
    expect(httpFetch.mock.calls[0]?.[1].signal.aborted).toBe(true)

    vi.setSystemTime(start + 15 * 60_000)
    const next = await fetchCodexRateLimits({ codexHomePath: home })
    expect(next.session?.usedPercent).toBe(62)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(httpFetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(start + 31 * 60_000)
    httpFetch.mockResolvedValueOnce(
      Response.json({ plan_type: 'plus', rate_limit_reset_credits: { available_count: 0 } })
    )
    expect((await fetchCodexRateLimits({ codexHomePath: home })).status).toBe('ok')
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(httpFetch).toHaveBeenCalledTimes(2)
  })

  it('keeps Retry-After when the guest cannot initialize by the owner deadline', async () => {
    useFakeDeadlines()
    const start = Date.now()
    const owner = AbortSignal.timeout(30_000)
    httpFetch.mockResolvedValueOnce(
      new Response('', { status: 429, headers: { 'retry-after': '3600' } })
    )
    spawn.mockImplementation(() => createFakeAppServerChild(() => {}))

    const poll = fetchCodexRateLimits({
      codexHomePath: `${wslHome}\\rate-limited`,
      signal: owner
    }).then((reading) => ({ reading, elapsed: Date.now() - start }))
    await vi.advanceTimersByTimeAsync(30_000)
    const result = await poll

    expect(result.elapsed).toBe(28_000)
    expect(result.reading.usageMetadata?.retryAtMs).toBe(start + 3_600_000)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(httpFetch).toHaveBeenCalledTimes(1)
  })

  it('does not make a usage request when the WSL distro has stopped', async () => {
    blockedWslDistro.mockResolvedValue({ state: 'stopped', distro: 'Ubuntu' })
    httpFetch.mockResolvedValue(Response.json({ plan_type: 'plus' }))

    const result = await fetchCodexRateLimits({ codexHomePath: wslHome })

    expect(result.status).toBe('error')
    expect(result.error).toContain('Ubuntu')
    expect(readWslAuth).not.toHaveBeenCalled()
    expect(httpFetch).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('uses one WSL app-server fallback and keeps the first HTTP error if initialize fails', async () => {
    httpFetch.mockImplementation(async () => new Response('', { status: 429 }))
    spawn.mockImplementation(() =>
      createFakeAppServerChild((request, _emitStdout, emitClose) => {
        if (request.method === 'initialize') {
          emitClose(1, null)
        }
      })
    )

    const result = await fetchCodexRateLimits({ codexHomePath: wslHome })

    expect(result.usageMetadata?.failureKind).toBe('rate-limited')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn.mock.calls[0][0].program.toLowerCase()).toMatch(/wsl\.exe$/)
    expect(httpFetch).toHaveBeenCalledTimes(1)
    expect(httpFetch.mock.invocationCallOrder[0]).toBeLessThan(spawn.mock.invocationCallOrder[0])
  })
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
