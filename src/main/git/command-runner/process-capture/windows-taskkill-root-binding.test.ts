import { EventEmitter } from 'node:events'
import type * as ChildProcessModule from 'node:child_process'
import type * as WorkerThreadChildProcessModule from '../../../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadChildRequest } from '../../../worker-thread-child-process/worker-thread-child-process-protocol'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { workerSpawn, nativeSpawn } = vi.hoisted(() => ({
  workerSpawn: vi.fn(),
  nativeSpawn: vi.fn()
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

import {
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { runWindowsTaskkill } from './spawned-command-tree-kill'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'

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

describe('a Codex probe bound to its child', () => {
  it('starts its tree kill on the worker, not on main', async () => {
    const child = Object.assign(liveRoot(), { pid: 4242, kill: () => true, stdin: null })
    const done = terminateCodexProbeChild(child, {
      platform: 'win32',
      drainMs: 0,
      hardKillWaitMs: 0,
      treeKillRoot: child
    })

    await vi.waitFor(() => expect(workerSpawn).toHaveBeenCalledOnce())
    expect(nativeSpawn).not.toHaveBeenCalled()
    killers[0].receive({ type: 'close', id: 1, code: 0, signal: null })
    await done
  })
})
