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

import { consumeCodexRateLimitResetCredit, fetchCodexRateLimits } from './codex-fetcher'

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

function createFakeAppServerChild(handler: FakeHandler) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: EventEmitter & { write: (data: string) => boolean }
    stdout: EventEmitter
    stderr: EventEmitter
    kill: () => boolean
    exitCode: number | null
  }
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  const emitStdout = (line: string) => child.stdout.emit('data', Buffer.from(`${line}\n`))
  const emitClose = (code: number | null, signal: NodeJS.Signals | null) => {
    child.exitCode = code
    child.emit('close', code, signal)
  }
  child.kill = () => {
    if (child.exitCode === null) {
      queueMicrotask(() => emitClose(0, null))
    }
    return true
  }
  child.stdin = Object.assign(new EventEmitter(), {
    write: (data: string) => {
      for (const line of data.split('\n')) {
        if (!line.trim()) {
          continue
        }
        const message = JSON.parse(line) as { id?: number; method: string; params?: unknown }
        queueMicrotask(() => handler(message, emitStdout, emitClose))
      }
      return true
    }
  })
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

  it('falls back to honest-client HTTP only when an older Codex CLI returns Method not found', async () => {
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
    httpFetch.mockResolvedValue(new Response(JSON.stringify({ code: 'reset' }), { status: 200 }))
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    const actual = await consumeCodexRateLimitResetCredit({
      codexHomePath: home,
      idempotencyKey: 'key-old-cli'
    })
    expect(actual).toBe('reset')
    expect(httpFetch).toHaveBeenCalledTimes(1)
    const headers = httpFetch.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers['User-Agent']).toBe('Orca')
    expect(headers.originator).toBe('orca')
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
