import { EventEmitter } from 'node:events'
import { ChildProcess } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import type * as CodexCommandModule from '../../../codex-cli/command'
import type * as WorkerThreadChildProcessModule from '../../../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadChildRequest } from '../../../worker-thread-child-process/worker-thread-child-process-protocol'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { workerSpawn, nativeSpawn, readViaRpc } = vi.hoisted(() => ({
  workerSpawn: vi.fn(),
  nativeSpawn: vi.fn(),
  readViaRpc: vi.fn()
}))

// Every way a taskkill could start is faked, so no test can end a real process tree.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcessModule>()),
  spawn: nativeSpawn
}))
vi.mock(
  '../../../worker-thread-child-process/worker-thread-child-process',
  async (importOriginal) => ({
    ...(await importOriginal<typeof WorkerThreadChildProcessModule>()),
    spawnProcessOnWorkerThread: workerSpawn,
    canSpawnOnWorkerThread: () => true
  })
)
vi.mock('@orca/process-host/windows-system-binary', () => ({
  windowsSystem32Binary: () => 'C:\\Windows\\System32\\taskkill.exe'
}))
vi.mock('../../../rate-limits/providers/codex/codex-rpc-rate-limit-probe', () => ({
  readCodexRateLimitsViaRpc: readViaRpc
}))
vi.mock('../../../rate-limits/providers/codex/codex-auth-presence', () => ({
  probeCodexAuthPresence: async () => 'present'
}))
vi.mock('../../../codex-cli/command', async (importOriginal) => ({
  ...(await importOriginal<typeof CodexCommandModule>()),
  resolveCodexCommand: () => 'codex'
}))

import {
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { runWindowsTaskkill } from './spawned-command-tree-kill'
import { CODEX_PROBE_SHUTDOWN_DRAIN_MS } from '../../../codex-cli/codex-probe-termination'
import { fetchCodexRateLimits } from '../../../rate-limits/providers/codex/codex-fetcher'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { stopCodexBackfillRecoveryProcess } from '../../../codex/history/index/codex-state-db-backfill-recovery-process'

let requests: WorkerThreadChildRequest['type'][]
let killers: WorkerThreadChildProcess[]

beforeEach(() => {
  requests = []
  killers = []
  nativeSpawn
    .mockReset()
    .mockImplementation(() =>
      Object.assign(new EventEmitter(), { unref: () => {}, kill: () => true, pid: 9 })
    )
  workerSpawn.mockReset().mockImplementation(() => {
    const killer = new WorkerThreadChildProcess(killers.length + 1, (request) => {
      requests.push(request.type)
      return true
    })
    killers.push(killer)
    return killer
  })
})

const liveRoot = (): EventEmitter & { exitCode: number | null; signalCode: null } =>
  Object.assign(new EventEmitter(), { exitCode: null, signalCode: null })

const loseWorker = (killer: WorkerThreadChildProcess): void => {
  killer.emit(
    'error',
    Object.assign(new Error('worker lost'), { code: WORKER_CHILD_ABANDONED_CODE })
  )
}

describe('Windows taskkill on the process worker', () => {
  it('starts a pid-only taskkill inline, with no queue wait before it opens the pid', () => {
    void runWindowsTaskkill([4242], 5_000)

    expect(workerSpawn).not.toHaveBeenCalled()
    expect(nativeSpawn.mock.calls.map(([, args]) => args)).toEqual([['/pid', '4242', '/t', '/f']])
  })

  it('withdraws a queued taskkill once its root exits', async () => {
    const root = liveRoot()
    const verdict = runWindowsTaskkill([4242], 5_000, root)

    root.exitCode = 0
    root.emit('exit')
    expect(requests).toContain('cancel-spawn')
    // The worker reads the flag as it dequeues, so a cancel still in flight cannot let it launch.
    expect(Atomics.load(workerSpawn.mock.calls[0][0].withdrawWhenSet, 0)).toBe(1)
    killers[0].receive({ type: 'exit', id: 1, code: null, signal: 'SIGTERM' })
    killers[0].receive({ type: 'close', id: 1, code: null, signal: 'SIGTERM' })

    await expect(verdict).resolves.toBe(false)
  })

  it('never reruns from main a lost taskkill whose root has exited', async () => {
    const root = liveRoot()
    const verdict = runWindowsTaskkill([4242], 5_000, root)

    root.exitCode = 0
    loseWorker(killers[0])

    await expect(verdict).resolves.toBe(false)
    expect(nativeSpawn).not.toHaveBeenCalled()
  })

  it('drops a lost taskkill from the main rerun when its root exits before the rerun starts', async () => {
    const root = liveRoot()
    const verdict = runWindowsTaskkill([4242], 5_000, root)

    loseWorker(killers[0])
    root.exitCode = 0

    await expect(verdict).resolves.toBe(false)
    expect(nativeSpawn).not.toHaveBeenCalled()
  })

  it('reruns lost taskkills from main without merging different waits', async () => {
    void runWindowsTaskkill([1111], 5_000, liveRoot())
    void runWindowsTaskkill([2222], 2_000, liveRoot())

    loseWorker(killers[0])
    loseWorker(killers[1])
    await Promise.resolve()

    expect(nativeSpawn.mock.calls.map(([, args]) => args)).toEqual([
      ['/pid', '1111', '/t', '/f'],
      ['/pid', '2222', '/t', '/f']
    ])
  })
})

describe('a taskkill bound to a root on the process worker', () => {
  it('never reruns from main once the worker that owned its root is lost', async () => {
    const root = new WorkerThreadChildProcess(99, () => true)
    const verdict = runWindowsTaskkill([4242], 5_000, root)

    expect(workerSpawn).toHaveBeenCalledWith(expect.anything(), undefined, root)
    loseWorker(killers[0])

    await expect(verdict).resolves.toBe(false)
    expect(nativeSpawn).not.toHaveBeenCalled()
  })
})

describe('Windows teardowns bound to their child', () => {
  const hostPlatform = process.platform
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: hostPlatform })
  })
  const taskkillRequested = (): void => {
    expect(nativeSpawn).not.toHaveBeenCalled()
    const taskkill = workerSpawn.mock.calls.find(([spec]) => spec.args.includes('/t'))
    expect(taskkill?.[0].withdrawWhenSet).toBeInstanceOf(Int32Array)
  }
  // Never spawned, so its kill() reaches no process.
  const nativeChild = (): ChildProcess =>
    Object.defineProperties(new ChildProcess(), {
      pid: { value: 4242 },
      stdin: { value: new PassThrough(), writable: true },
      stdout: { value: new PassThrough(), writable: true },
      stderr: { value: new PassThrough(), writable: true }
    })

  it('queues the Codex rate-limit probe tree kill on the probe worker', async () => {
    readViaRpc.mockImplementation(async ({ terminate }: { terminate: () => Promise<void> }) => {
      void terminate()
      await vi.advanceTimersByTimeAsync(CODEX_PROBE_SHUTDOWN_DRAIN_MS)
      return { provider: 'codex', status: 'error' }
    })
    workerSpawn.mockImplementationOnce(() => {
      const probe = new WorkerThreadChildProcess(50, () => true)
      probe.receive({ type: 'spawn', id: 50, pid: 4242 })
      return probe
    })

    await fetchCodexRateLimits({ codexHomePath: tmpdir() })

    const probe = workerSpawn.mock.results[0].value
    expect(workerSpawn).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: ['/pid', '4242', '/t', '/f'] }),
      undefined,
      probe
    )
    expect(nativeSpawn).not.toHaveBeenCalled()
  })

  it('queues a Windows provider teardown on the worker, bound to its child', async () => {
    const child = nativeChild()
    const managed = spawnManagedProviderProcess(
      { command: 'agent', args: [], cwd: tmpdir() },
      { site: 'test', platform: 'win32', allowHost: false, spawnImpl: () => child }
    )

    void managed.terminateTree()
    await vi.waitFor(taskkillRequested)
  })

  it('queues the Windows backfill recovery tree kill on the worker, bound to its child', async () => {
    const child = nativeChild()

    void stopCodexBackfillRecoveryProcess(child, false)
    await vi.advanceTimersByTimeAsync(CODEX_PROBE_SHUTDOWN_DRAIN_MS)
    await vi.waitFor(taskkillRequested)
  })
})
