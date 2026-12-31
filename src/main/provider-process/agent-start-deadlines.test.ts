import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { readCodexRateLimitsViaRpc } from '../rate-limits/providers/codex/codex-rpc-rate-limit-probe'

type DeferredChild = ChildProcess & {
  ready: Promise<void>
  spawnNow: (pid?: number) => void
  finish: (code?: number) => void
}

function createDeferredChild(onStdin?: (line: string, child: DeferredChild) => void): DeferredChild {
  const ready = Promise.withResolvers<void>()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let pid: number | undefined
  let exitCode: number | null = null
  const signalCode: NodeJS.Signals | null = null
  let closed = false

  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    ready: ready.promise,
    killed: false,
    connected: false,
    get pid() {
      return pid
    },
    get exitCode() {
      return exitCode
    },
    signalCode,
    kill() {
      child.killed = true
      child.finish(null)
      return true
    },
    spawnNow(nextPid = 4242) {
      pid = nextPid
      ready.resolve()
      child.emit('spawn')
    },
    finish(code: number | null = 0) {
      if (closed) {
        return
      }
      closed = true
      exitCode = code
      ready.resolve()
      stdout.end()
      stderr.end()
      child.emit('exit', code, null)
      child.emit('close', code, null)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the ChildProcess members exercised by these callers.
  }) as unknown as DeferredChild

  if (onStdin) {
    let buf = ''
    stdin.on('data', (chunk: Buffer | string) => {
      buf += chunk.toString()
      let idx: number
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) {
          onStdin(line, child)
        }
      }
    })
  }
  return child
}

afterEach(() => {
  vi.useRealTimers()
})

describe('agent start deadlines wait for ready', () => {
  it('waits out a 47 s deferred ready without timing out or spawning twice, then enforces the deadline', async () => {
    vi.useFakeTimers()

    // 1. Model catalog listing (15 s deadline) survives a 47 s spawn and spawns once.
    let listingSpawns = 0
    let listingChild!: DeferredChild
    const listing = runAgentModelCatalogListing(
      { command: 'agent', args: ['models'], cwd: process.cwd() },
      {
        site: 'test-listing',
        platform: 'win32',
        timeoutMs: 15_000,
        spawnImpl: () => {
          listingSpawns += 1
          listingChild = createDeferredChild()
          return listingChild
        }
      }
    )
    await vi.advanceTimersByTimeAsync(47_000)
    expect(listingSpawns).toBe(1)
    listingChild.spawnNow()
    listingChild.stdout.write('model-a\n')
    listingChild.finish(0)
    await expect(listing).resolves.toBe('model-a\n')
    expect(listingSpawns).toBe(1)

    // 2. Codex app-server session (10 s deadline) survives a 47 s spawn and starts nothing twice.
    let sessionSpawns = 0
    let sessionChild!: DeferredChild
    const session = runCodexAppServerSession(
      {
        command: 'codex',
        args: ['app-server'],
        cwd: process.cwd(),
        cliPath: null,
        timeoutMs: 10_000,
        allowHost: false
      },
      async () => 'ok',
      () => {
        sessionSpawns += 1
        sessionChild = createDeferredChild((line, child) => {
          const msg: unknown = JSON.parse(line)
          if (
            typeof msg === 'object' &&
            msg !== null &&
            'method' in msg &&
            msg.method === 'initialize' &&
            'id' in msg &&
            typeof msg.id === 'number'
          ) {
            child.stdout.write(`${JSON.stringify({ id: msg.id, result: {} })}\n`)
          }
        })
        return sessionChild
      }
    )
    await vi.advanceTimersByTimeAsync(47_000)
    expect(sessionSpawns).toBe(1)
    sessionChild.spawnNow()
    await expect(session).resolves.toBe('ok')
    expect(sessionSpawns).toBe(1)

    // 3. Codex usage probe (30 s init deadline) survives a 47 s spawn, then times out 30 s after ready.
    const usageChild = createDeferredChild()
    const terminate = vi.fn(async () => {
      usageChild.finish(null)
    })
    const usage = readCodexRateLimitsViaRpc({
      child: usageChild,
      codexCommand: 'codex',
      initTimeoutMs: 30_000,
      rpcTimeoutMs: 10_000,
      terminate
    })
    await vi.advanceTimersByTimeAsync(47_000)
    expect(terminate).not.toHaveBeenCalled()
    usageChild.spawnNow()
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(usage).resolves.toMatchObject({ status: 'error', error: 'RPC timeout' })
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('cancels immediately when aborted before ready ever settles', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    let child!: DeferredChild
    const listing = runAgentModelCatalogListing(
      { command: 'agent', args: ['models'], cwd: process.cwd() },
      {
        site: 'test-cancel',
        platform: 'win32',
        timeoutMs: 15_000,
        signal: abort.signal,
        spawnImpl: () => {
          child = createDeferredChild()
          return child
        }
      }
    )
    abort.abort()
    await expect(listing).rejects.toThrow('listing stopped')
    expect(child.killed).toBe(true)
  })
})
