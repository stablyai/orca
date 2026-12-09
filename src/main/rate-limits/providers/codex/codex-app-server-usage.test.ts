import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn } = vi.hoisted(() => ({ httpFetch: vi.fn(), spawn: vi.fn() }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))

import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import * as codexBackendAuth from './codex-backend-auth'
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

function chatgptAuth(expSeconds: number, lastRefresh?: string): string {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')
  return JSON.stringify({
    ...(lastRefresh ? { last_refresh: lastRefresh } : {}),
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

describe('Codex app-server-first usage with honest HTTP fallback', () => {
  it('reads System default usage and reset credits via app-server first when token is fresh', async () => {
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimits/read') {
          emitStdout(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              result: {
                rateLimits: {
                  planType: 'plus',
                  primary: { usedPercent: 37, windowDurationMins: 300 }
                },
                rateLimitResetCredits: {
                  availableCount: 2,
                  nextExpiresAt: NOW_SECONDS + 86_400
                }
              }
            })
          )
        }
      })
    )
    const home = homeWithAuth(
      chatgptAuth(NOW_SECONDS + 3600, new Date(NOW_MS - 3_600_000).toISOString())
    )
    const result = await fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: true })
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(37)
    expect(result.rateLimitResetCredits?.availableCount).toBe(2)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('re-checks System default freshness inside the home lock so a slow lock wait never spawns app-server', async () => {
    httpFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18_000 } },
          rate_limit_reset_credits: { available_count: 0 }
        })
      )
    )
    // Token expires in 7 minutes: fresh before lock wait, inside Codex's 5m window after 121s wait.
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 7 * 60))
    const releaseLock = Promise.withResolvers<void>()
    const lockEntered = Promise.withResolvers<void>()
    const holder = withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(home), async () => {
      lockEntered.resolve()
      await releaseLock.promise
    })
    await lockEntered.promise
    const preLockCheckDone = Promise.withResolvers<void>()
    const origFresh = codexBackendAuth.isCodexAuthFreshForAppServer
    const freshSpy = vi
      .spyOn(codexBackendAuth, 'isCodexAuthFreshForAppServer')
      .mockImplementation(async (...args) => {
        const result = await origFresh(...args)
        preLockCheckDone.resolve()
        return result
      })
    try {
      const pending = fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: true })
      await preLockCheckDone.promise
      vi.setSystemTime(NOW_MS + 121_000)
      releaseLock.resolve()
      await holder
      const result = await pending
      expect(result.status).toBe('ok')
      expect(result.session?.usedPercent).toBe(42)
      expect(spawn).not.toHaveBeenCalled()
      expect(httpFetch).toHaveBeenCalledTimes(1)
    } finally {
      freshSpy.mockRestore()
    }
  })

  it('falls back to honest-client HTTP for System default when Codex CLI is missing (ENOENT)', async () => {
    spawn.mockImplementation(() => {
      const child = createFakeAppServerChild(() => {})
      queueMicrotask(() => {
        const err = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
        child.emit('error', err)
      })
      return child
    })
    httpFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: { primary_window: { used_percent: 15, limit_window_seconds: 18_000 } },
          rate_limit_reset_credits: { available_count: 0 }
        })
      )
    )
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    const result = await fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: true })
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(15)
    expect(httpFetch).toHaveBeenCalledTimes(1)
  })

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
