import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { AtRestCommandCatalog } from '../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { readCodexRateLimitsViaRpc } from '../rate-limits/providers/codex/codex-rpc-rate-limit-probe'
import {
  PROVIDER_SPAWN_TIMEOUT_MS,
  armDeadlineAfterSpawn,
  createPausableDeadline
} from './provider-child'

type DeferredChild = Omit<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr'> & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  ready: Promise<void>
  spawnNow: (pid?: number) => void
  finish: (code?: number | null) => void
}

function createDeferredChild(
  onStdin?: (line: string, child: DeferredChild) => void
): DeferredChild {
  const ready = Promise.withResolvers<void>()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let pid: number | undefined
  let exitCode: number | null = null
  const signalCode: NodeJS.Signals | null = null
  let killed = false
  let closed = false

  const raw: unknown = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    ready: ready.promise,
    connected: false,
    get killed() {
      return killed
    },
    get pid() {
      return pid
    },
    get exitCode() {
      return exitCode
    },
    signalCode,
    kill() {
      killed = true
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
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the ChildProcess members exercised by these callers.
  const child = raw as DeferredChild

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
  vi.restoreAllMocks()
})

describe('agent start deadlines wait for ready', () => {
  it('waits out a 47 s deferred ready without timing out, then enforces the deadline', async () => {
    vi.useFakeTimers()

    // 1. Model catalog listing (15 s deadline) survives a 47 s spawn.
    let listingChild!: DeferredChild
    const listing = runAgentModelCatalogListing(
      { command: 'agent', args: ['models'], cwd: process.cwd() },
      {
        site: 'test-listing',
        platform: 'win32',
        timeoutMs: 15_000,
        spawnImpl: () => {
          listingChild = createDeferredChild()
          return listingChild
        }
      }
    )
    await vi.advanceTimersByTimeAsync(47_000)
    listingChild.spawnNow()
    listingChild.stdout.write('model-a\n')
    listingChild.finish(0)
    await expect(listing).resolves.toBe('model-a\n')

    // 2. Codex app-server session (10 s deadline) survives a 47 s spawn.
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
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
    sessionChild.spawnNow()
    await expect(session).resolves.toBe('ok')
    platformSpy.mockRestore()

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

  it('ends the wait after 120 s when ready never settles', async () => {
    vi.useFakeTimers()

    const stuckReady = new Promise<void>(() => {})
    const onTimeout = vi.fn()
    armDeadlineAfterSpawn({ pid: undefined, ready: stuckReady }, 15_000, onTimeout)

    const pausable = createPausableDeadline(20_000, () => new Error('timed out'))
    pausable.hold({ pid: undefined, spawned: stuckReady })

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

    await vi.advanceTimersByTimeAsync(PROVIDER_SPAWN_TIMEOUT_MS - 1)
    expect(onTimeout).not.toHaveBeenCalled()
    expect(pausable.signal.aborted).toBe(false)
    expect(terminate).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(pausable.signal.aborted).toBe(true)
    expect(pausable.signal.reason).toEqual(new Error('timed out'))
    await expect(usage).resolves.toMatchObject({ status: 'error', error: 'RPC timeout' })
    expect(terminate).toHaveBeenCalledTimes(1)
    pausable.dispose()
  })

  it('reads the commands of a resting chat through a real scan', async () => {
    const commands = [{ name: 'review', kind: 'command' as const }]
    const chat = { provider: 'claude', location: { workspaceId: 'w1', executionHostId: 'local' } }
    const catalog = new AtRestCommandCatalog({
      label: 'test',
      accepts: () => true,
      resolveWorkspacePath: async () => process.cwd(),
      scan: async () => ({ commands, fromAgent: true })
    })
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only the provider, location and account of a record.
      const read = catalog.settled(chat as unknown as AgentSessionRecord, 5_000)
      await expect(read).resolves.toEqual(commands)
    } finally {
      catalog.dispose()
    }
  })
})
