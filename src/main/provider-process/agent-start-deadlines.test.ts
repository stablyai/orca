import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'
import { runOpenCodeTextTask } from '../opencode/text-tasks/opencode-text-task'
import { cancelLocalGeneration } from '../text-generation/execution/source-control-generation-lanes'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { AtRestCommandCatalog } from '../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { PiAtRestCommandCatalog } from '../pi/rpc/options/rpc-at-rest-commands'
import { connectPiSessionlessProbe } from '../pi/rpc/options/rpc-model-catalog-probe'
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
  ready?: Promise<void>
  supervised?: boolean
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

  const raw: unknown = Object.defineProperties(
    Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      ready: ready.promise,
      connected: false,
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
    }),
    {
      killed: { get: () => killed, enumerable: true },
      pid: { get: () => pid, enumerable: true },
      exitCode: { get: () => exitCode, enumerable: true }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the ChildProcess members exercised by these callers.
  const child = raw as DeferredChild

  if (onStdin) {
    let buf = ''
    const read = (chunk: Buffer | string): void => {
      buf += chunk.toString()
      let idx: number
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) {
          onStdin(line, child)
        }
      }
    }
    // A process that does not exist yet cannot answer.
    void ready.promise.then(() => stdin.on('data', read).once('end', () => child.finish()))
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

  it('gives Pi its full answer time after a 25 s start', async () => {
    vi.useFakeTimers()
    const opened = Promise.withResolvers<DeferredChild>()
    const catalog = new PiAtRestCommandCatalog({
      resolveWorkspacePath: async () => process.cwd(),
      resolveEnvironment: async () => ({}),
      resolveCommand: () => 'pi',
      probeVersion: async () => ({ version: '99.0.0' }),
      connect: (launch) => {
        vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
        return connectPiSessionlessProbe(launch, () => {
          const child = createDeferredChild((line) => {
            const { id }: { id: string } = JSON.parse(line)
            const data = { commands: [{ name: 'review', source: 'extension' }] }
            const reply = { type: 'response', id, command: 'get_commands', success: true, data }
            setTimeout(() => child.stdout.write(`${JSON.stringify(reply)}\n`), 13_000)
          })
          opened.resolve(child)
          return child
        })
      }
    })
    const chat = {
      provider: 'pi',
      location: { workspaceId: 'w1', executionHostId: 'local', wslDistro: null },
      accountHome: { path: process.cwd() }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only the provider, location and account of a record.
    const read = catalog.settled(chat as unknown as AgentSessionRecord, 60_000, true)
    const child = await opened.promise
    await vi.advanceTimersByTimeAsync(25_000)
    child.spawnNow()
    await vi.advanceTimersByTimeAsync(13_000)
    await expect(read).resolves.toContainEqual({ name: 'review', kind: 'command' })
    catalog.dispose()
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

  it('gives OpenCode text tasks full version-check and task limits after deferred or blocking starts', async () => {
    vi.useFakeTimers()
    // Route AbortSignal.timeout through fake timers so non-deferred timeouts fail on the test clock.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms)
      return controller.signal
    })
    const plan = {
      binary: '/fake/opencode-start-deadline-test',
      args: [],
      stdinPayload: 'Summarize this diff.',
      label: 'OpenCode',
      openCodeTask: { prefixArgs: [], runArgs: [] }
    }
    const children: DeferredChild[] = []
    const run = runOpenCodeTextTask({
      plan,
      target: { kind: 'local', cwd: process.cwd(), env: {} },
      operation: 'commit-message',
      timeoutMs: 30_000,
      spawnAgent: () => {
        const child = createDeferredChild()
        child.supervised = true
        children.push(child)
        return child
      }
    })

    // 1. Version probe (5 s limit) survives a 47 s deferred start, then answers.
    expect(children).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(47_000)
    expect(children[0].killed).toBe(false)
    children[0].spawnNow(4101)
    children[0].stdout.write('1.2.3\n')
    children[0].finish(0)
    await vi.waitFor(() => expect(children).toHaveLength(2))

    // 2. Private server survives a 47 s deferred start without eating the 30 s task limit.
    await vi.advanceTimersByTimeAsync(47_000)
    expect(children[1].killed).toBe(false)
    children[1].spawnNow(4102)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(children[1].killed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(run).resolves.toMatchObject({ success: false, errorCode: 'timedOut' })
    expect(children[1].killed).toBe(true)

    // 3. Blocking synchronous starts (Windows-style pid without ready) do not consume the 30 s limit.
    const blockingChildren: DeferredChild[] = []
    let nextPid = 4201
    const blockingRun = runOpenCodeTextTask({
      plan: { ...plan, binary: '/fake/opencode-blocking-start-test' },
      target: { kind: 'local', cwd: process.cwd(), env: {} },
      operation: 'commit-message',
      timeoutMs: 30_000,
      spawnAgent: () => {
        vi.advanceTimersByTime(47_000)
        const child = createDeferredChild()
        child.spawnNow(nextPid++)
        child.ready = undefined
        child.supervised = true
        blockingChildren.push(child)
        return child
      }
    })
    expect(blockingChildren).toHaveLength(1)
    blockingChildren[0].stdout.write('1.2.3\n')
    blockingChildren[0].finish(0)
    await vi.waitFor(() => expect(blockingChildren).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(29_999)
    expect(blockingChildren[1].killed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(blockingRun).resolves.toMatchObject({ success: false, errorCode: 'timedOut' })
    expect(blockingChildren[1].killed).toBe(true)

    // 4. A retry joining a cached version check that is still starting pauses its task limit until spawn, then counts time after spawn.
    const sharedPlan = { ...plan, binary: '/fake/opencode-shared-probe-start-test' }
    const sharedChildren: DeferredChild[] = []
    const spawnShared = () => {
      const child = createDeferredChild()
      child.supervised = true
      sharedChildren.push(child)
      return child
    }
    const canceledRun = runOpenCodeTextTask({
      plan: sharedPlan,
      target: { kind: 'local', cwd: process.cwd(), env: {} },
      operation: 'commit-message',
      timeoutMs: 30_000,
      spawnAgent: spawnShared
    })
    expect(sharedChildren).toHaveLength(1)
    cancelLocalGeneration('commit-message', process.cwd())
    await expect(canceledRun).resolves.toMatchObject({ success: false, canceled: true })

    const joinedRun = runOpenCodeTextTask({
      plan: sharedPlan,
      target: { kind: 'local', cwd: process.cwd(), env: {} },
      operation: 'commit-message',
      timeoutMs: 30_000,
      spawnAgent: spawnShared
    })
    expect(sharedChildren).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(47_000)
    expect(sharedChildren[0].killed).toBe(false)
    sharedChildren[0].spawnNow(4301)
    await vi.advanceTimersByTimeAsync(2_000)
    sharedChildren[0].stdout.write('1.2.3\n')
    sharedChildren[0].finish(0)
    await vi.waitFor(() => expect(sharedChildren).toHaveLength(2))

    sharedChildren[1].spawnNow(4302)
    await vi.advanceTimersByTimeAsync(27_999)
    expect(sharedChildren[1].killed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(joinedRun).resolves.toMatchObject({ success: false, errorCode: 'timedOut' })
    expect(sharedChildren[1].killed).toBe(true)
  })
})
