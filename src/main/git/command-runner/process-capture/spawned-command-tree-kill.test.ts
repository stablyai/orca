import { ChildProcess, spawn } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread,
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'
import type * as WorkerChildModule from '../../../worker-thread-child-process/worker-thread-child-process'
import { killAbandonedWorkerChildTree, killSpawnedCommandTree } from './spawned-command-tree-kill'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})
// The process worker's entry is build output absent from src/; a worker-hosted taskkill is faked per test.
vi.mock(
  '../../../worker-thread-child-process/worker-thread-child-process',
  async (importOriginal) => ({
    ...(await importOriginal<typeof WorkerChildModule>()),
    canSpawnOnWorkerThread: vi.fn(() => false),
    spawnProcessOnWorkerThread: vi.fn()
  })
)

const originalPlatform = process.platform
let root: ChildProcess | null = null

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.useRealTimers()
  root?.kill('SIGKILL')
  root = null
})

async function startRoot(): Promise<ChildProcess> {
  root = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: 'ignore' })
  await once(root, 'spawn')
  return root
}

/** A taskkill still walking the tree; it ends only when the test closes it. */
function launchSlowTaskkill(): ChildProcess {
  const walker = new ChildProcess()
  vi.spyOn(walker, 'kill').mockReturnValue(true)
  vi.mocked(spawn).mockReturnValueOnce(walker)
  return walker
}

/** A taskkill the process worker hosts; it emits 'spawn' only once the worker reaches it. */
function launchWorkerTaskkill(): WorkerThreadChildProcess {
  const walker = new WorkerThreadChildProcess(1, () => true)
  vi.spyOn(walker, 'kill').mockReturnValue(true)
  vi.mocked(canSpawnOnWorkerThread).mockReturnValueOnce(true)
  vi.mocked(spawnProcessOnWorkerThread).mockReturnValueOnce(walker)
  return walker
}

function startStopOnWindows(child: ChildProcess): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  return killSpawnedCommandTree(child)
}

async function stopOnWindows(child: ChildProcess): Promise<void> {
  const stopped = startStopOnWindows(child)
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped
}

// A root killed mid-walk strands the descendants taskkill has not reached, like Git's real child under its cmd shim.
it('settles at the caller wait but keeps the root until the slow walk fails', async () => {
  const child = await startRoot()
  const walker = launchSlowTaskkill()
  await stopOnWindows(child)
  await vi.advanceTimersByTimeAsync(20_000)
  await new Promise((resolve) => setImmediate(resolve))

  expect(walker.kill).not.toHaveBeenCalled()
  expect(child.exitCode ?? child.signalCode).toBeNull()

  const rootExit = once(child, 'exit')
  walker.emit('close', 1)
  await rootExit
})

// Once the root is gone its pid may be reused, so a walk still running must end shortly after.
it('ends a walk that outlives its root', async () => {
  const child = await startRoot()
  const walker = launchSlowTaskkill()
  await stopOnWindows(child)
  const rootExit = once(child, 'exit')
  child.kill('SIGKILL')
  await rootExit
  expect(walker.kill).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(2_000)
  expect(walker.kill).toHaveBeenCalled()
})

// A wedged walk is given up at its deadline, and only then is the root ended by its handle.
it('kills the root once a wedged walk reaches its deadline', async () => {
  const child = await startRoot()
  const walker = launchSlowTaskkill()
  await stopOnWindows(child)
  const rootExit = once(child, 'exit')
  await vi.advanceTimersByTimeAsync(28_000)
  expect(walker.kill).toHaveBeenCalled()
  await rootExit
})

// The worker may not reach a queued taskkill before the root exits; it must not later walk a reused pid.
it('withdraws a worker-queued walk once its root has exited', async () => {
  const child = await startRoot()
  const walker = launchWorkerTaskkill()
  const stopped = startStopOnWindows(child)
  const rootExit = once(child, 'exit')
  child.kill('SIGKILL')
  await rootExit
  await vi.advanceTimersByTimeAsync(2_000)
  expect(walker.kill).toHaveBeenCalled()
  await stopped
})

// A walk that succeeds after the caller's wait ended the tree itself, so the root is not killed by its handle.
it('leaves the root to a worker-hosted walk that succeeds late', async () => {
  const child = await startRoot()
  const walker = launchWorkerTaskkill()
  const stopped = startStopOnWindows(child)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped
  walker.emit('close', 0)
  await vi.advanceTimersByTimeAsync(30_000)
  await new Promise((resolve) => setImmediate(resolve))

  expect(walker.kill).not.toHaveBeenCalled()
  expect(child.exitCode ?? child.signalCode).toBeNull()
})

function abandonedWorkerError(): Error & { code: string } {
  return Object.assign(new Error('Child process worker exited with code 1'), {
    code: WORKER_CHILD_ABANDONED_CODE
  })
}

// Worker loss during the extended cleanup window must not let the already-settled caller wait block a main-thread fallback for a surviving tree.
it('reruns taskkill from main and waits for it when the worker exits during a slow walk of a live root', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(10, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_999

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  const mainFallback = launchSlowTaskkill()
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  let abandonedResolved = false
  void abandonedPromise.then(() => {
    abandonedResolved = true
  })
  walker.emit('error', abandonedWorkerError())
  await Promise.resolve()
  await Promise.resolve()

  expect(abandonedResolved).toBe(false)
  expect(vi.mocked(spawn)).toHaveBeenLastCalledWith(
    expect.stringMatching(/taskkill\.exe$/i),
    ['/pid', String(realRoot.pid), '/t', '/f'],
    expect.objectContaining({ stdio: 'ignore', windowsHide: true })
  )

  mainFallback.emit('close', 0)
  await expect(abandonedPromise).resolves.toBe(true)
})

// If the main-thread fallback also fails after worker loss, the dead worker's stand-in kill() is a no-op so main kills the surviving root directly.
it('kills a surviving worker-owned root directly when the post-loss fallback fails', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(11, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_998

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  const mainFallback = launchSlowTaskkill()
  const rootExit = once(realRoot, 'exit')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await Promise.resolve()
  await Promise.resolve()

  mainFallback.emit('close', 1)
  await expect(abandonedPromise).resolves.toBe(false)
  await rootExit
})

// If the root is already gone when the worker dies mid-walk, main must not launch a second taskkill on a potentially reused PID.
it('does not rerun taskkill after worker loss when the root is already gone', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(12, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_997

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  const rootExit = once(realRoot, 'exit')
  realRoot.kill('SIGKILL')
  await rootExit

  vi.mocked(spawn).mockClear()
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)
  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
})
