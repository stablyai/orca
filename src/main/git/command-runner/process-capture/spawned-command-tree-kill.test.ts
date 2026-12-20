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
import { readOrcaChromiumProcessPids } from '../../../pty/process-retirement/orca-chromium-process-pids'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../../windows/windows-process-table'
import {
  endAbandonedWorkerChild,
  killAbandonedWorkerChildTree,
  killSpawnedCommandTree
} from './spawned-command-tree-kill'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})
// The own-Chromium guard reads Electron app metrics absent from vitest; pin them per test.
vi.mock('../../../pty/process-retirement/orca-chromium-process-pids', () => ({
  readOrcaChromiumProcessPids: vi.fn((): ReadonlySet<number> | null => new Set())
}))
vi.mock('../../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: vi.fn(() => false),
  readWindowsProcessCreationTime: vi.fn((): number | null => null),
  readWindowsProcessIdentityTableFresh: vi.fn(async (): Promise<WindowsProcessIdentityRow[]> => [])
}))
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
  vi.mocked(readOrcaChromiumProcessPids).mockImplementation(() => new Set())
  vi.mocked(isWindowsProcessStartTimeAvailable).mockImplementation(() => false)
  vi.mocked(readWindowsProcessCreationTime).mockImplementation(() => null)
  vi.mocked(readWindowsProcessIdentityTableFresh).mockImplementation(async () => [])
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

// If the root is already gone when the worker dies mid-walk, its pid may be reused: no second taskkill and no raw fallback kill.
it('does not rerun taskkill or raw-kill the pid after worker loss when the root is already gone', async () => {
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
  const rawKill = vi.spyOn(process, 'kill')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)
  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  // Signal-0 liveness probes are fine; an actual signal to the gone (reusable) pid is not.
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  rawKill.mockRestore()
})

// ESRCH at worker loss latches: a pid reused between that probe and the fallback's re-check must not be signaled.
it('does not raw-kill a reused pid when the root was proven gone at worker loss', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(14, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_995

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
  // The first liveness probe sees the gone root; the pid then reads occupied again, as a reused pid would.
  let probed = false
  const rawKill = vi
    .spyOn(process, 'kill')
    .mockImplementation((pid: number, signal?: string | number): true => {
      if (pid === realRoot.pid && signal === 0 && !probed) {
        probed = true
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  rawKill.mockRestore()
})

// A refusal at worker loss latches: metrics failing open in the fallback's fresh re-check must not re-admit the pid.
it('does not raw-kill an own-Chromium root pid when metrics fail open after the refusal', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(15, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_994

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  // The rerun check reads own Chromium; the next read fails open empty, as unreadable metrics do.
  vi.mocked(readOrcaChromiumProcessPids).mockReturnValueOnce(new Set([workerChild.pid ?? -1]))
  vi.mocked(spawn).mockClear()
  const rawKill = vi.spyOn(process, 'kill').mockImplementation((): true => true)
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  rawKill.mockRestore()
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
})

// A root pid reused by Orca's own Chromium must be refused: no main-thread rerun and no raw fallback kill.
it('refuses the post-loss rerun and raw root kill when the root pid is own Chromium', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(13, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_996

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  vi.mocked(readOrcaChromiumProcessPids).mockReturnValue(new Set([workerChild.pid ?? -1]))
  vi.mocked(spawn).mockClear()
  const rawKill = vi.spyOn(process, 'kill')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
  rawKill.mockRestore()
})

// A non-ESRCH liveness probe error (EPERM / transient Windows denial) must fail closed, never signaling the numeric pid.
it('does not rerun taskkill or raw-kill the pid when signal-0 fails with EPERM at worker loss', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(16, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_993

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  vi.mocked(spawn).mockClear()
  const rawKill = vi
    .spyOn(process, 'kill')
    .mockImplementation((pid: number, signal?: string | number): true => {
      if (pid === realRoot.pid && signal === 0) {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      }
      return true
    })
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  rawKill.mockRestore()
})

// A reused PID with a different Windows creation time must block both the post-loss taskkill rerun and raw root kill.
it('does not rerun taskkill or raw-kill when the bound Windows creation time changes before worker loss', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  let currentCreationTime: number | null = 1_700_000_000_001
  vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === realRoot.pid ? currentCreationTime : null
  )

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const workerChild = new WorkerThreadChildProcess(17, () => workerAlive)
  workerChild.receive({ type: 'spawn', id: 17, pid: realRoot.pid })
  const walker = launchWorkerTaskkill()
  walker.pid = 99_992

  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  currentCreationTime = 1_700_000_009_999
  vi.mocked(spawn).mockClear()
  const rawKill = vi.spyOn(process, 'kill')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
  rawKill.mockRestore()
})

// If PID reuse happens across the batchTaskkill microtask boundary, dispatch drops the PID and refuses raw fallback kill.
it('drops a PID whose creation time changes before the batchTaskkill microtask runs', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  let currentCreationTime: number | null = 1_700_000_000_002
  vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === realRoot.pid ? currentCreationTime : null
  )

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const workerChild = new WorkerThreadChildProcess(18, () => workerAlive)
  workerChild.receive({ type: 'spawn', id: 18, pid: realRoot.pid })
  const walker = launchWorkerTaskkill()
  walker.pid = 99_991

  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  vi.mocked(spawn).mockClear()
  const rawKill = vi.spyOn(process, 'kill')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  // Mutate creation time synchronously after worker-loss enqueues batchTaskkill, before its microtask executes.
  currentCreationTime = 1_700_000_019_999
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
  rawKill.mockRestore()
})

// If PID reuse happens while the main-thread fallback taskkill is running, killFallbackRoot must not raw-kill the reused PID.
it('does not raw-kill in fallback when the bound Windows creation time changes during main taskkill', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  let currentCreationTime: number | null = 1_700_000_000_003
  vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === realRoot.pid ? currentCreationTime : null
  )

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const workerChild = new WorkerThreadChildProcess(19, () => workerAlive)
  workerChild.receive({ type: 'spawn', id: 19, pid: realRoot.pid })
  const walker = launchWorkerTaskkill()
  walker.pid = 99_990

  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  const mainFallback = launchSlowTaskkill()
  const rawKill = vi.spyOn(process, 'kill')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await Promise.resolve()
  await Promise.resolve()

  currentCreationTime = 1_700_000_029_999
  mainFallback.emit('close', 1)
  await expect(abandonedPromise).resolves.toBe(false)

  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
  rawKill.mockRestore()
})

// Unreadable own-Chromium metrics must fail closed: no main-thread rerun and no raw fallback kill.
it('refuses the post-loss rerun and raw root kill when own-Chromium metrics are unreadable', async () => {
  const realRoot = await startRoot()
  let workerAlive = true
  const workerChild = new WorkerThreadChildProcess(20, () => workerAlive)
  workerChild.pid = realRoot.pid
  const walker = launchWorkerTaskkill()
  walker.pid = 99_989

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)
  walker.emit('spawn')
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped

  vi.mocked(readOrcaChromiumProcessPids).mockReturnValue(null)
  vi.mocked(spawn).mockClear()
  const rawKill = vi.spyOn(process, 'kill')
  workerAlive = false
  const abandonedPromise = killAbandonedWorkerChildTree(workerChild)
  walker.emit('error', abandonedWorkerError())
  await expect(abandonedPromise).resolves.toBe(false)

  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(
    rawKill.mock.calls.filter(([pid, signal]) => pid === realRoot.pid && signal !== 0)
  ).toEqual([])
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
  rawKill.mockRestore()
})

const BOUND_ROOT_CREATED_MS = 1_700_000_000_000
const REUSED_PID_CREATED_MS = 1_700_000_050_000

type ReusedPidWorld = {
  /** Process snapshot rows, read when a scan runs. */
  table: (pid: number) => WindowsProcessIdentityRow[] | Promise<WindowsProcessIdentityRow[]>
  /** The creation time a single-process read reports for the pid; defaults to the new occupant's. */
  creationTimeAtPid?: () => number | null
  boundCreationTimeMs?: number | null
}

/** A Git writer whose worker died after binding its root's creation time; the live test process now holds that pid. */
async function abandonWriterOnReusedPid(world: ReusedPidWorld): Promise<{
  occupantPid: number
  terminated: () => boolean
  rawKill: ReturnType<typeof vi.spyOn>
}> {
  const occupant = await startRoot()
  const occupantPid = occupant.pid!
  const creationTimeAtPid = world.creationTimeAtPid ?? (() => REUSED_PID_CREATED_MS)
  vi.mocked(spawn).mockClear()
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === occupantPid ? creationTimeAtPid() : null
  )
  const rawKill = vi.spyOn(process, 'kill')
  const terminated = await abandonFencedWriter(occupantPid, world.table, world.boundCreationTimeMs)
  return { occupantPid, terminated, rawKill }
}

/** Abandons a Windows Git writer whose worker died after binding its root at `pid`; the getter reports whether its fences were released. */
async function abandonFencedWriter(
  pid: number,
  table: ReusedPidWorld['table'],
  boundCreationTimeMs: number | null = BOUND_ROOT_CREATED_MS
): Promise<() => boolean> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
  vi.mocked(readWindowsProcessIdentityTableFresh).mockImplementation(async () => table(pid))
  const writer = new WorkerThreadChildProcess(30, () => false)
  writer.receive({ type: 'spawn', id: 30, pid, creationTimeMs: boundCreationTimeMs })
  let ended = false
  endAbandonedWorkerChild(writer, undefined, () => {
    ended = true
  })
  await vi.advanceTimersByTimeAsync(0)
  return () => ended
}

function occupantRow(pid: number): WindowsProcessIdentityRow {
  return { pid, ppid: 4, name: 'svchost.exe', creationTimeMs: REUSED_PID_CREATED_MS }
}

function originalChildRow(ppid: number): WindowsProcessIdentityRow {
  // Whole-millisecond times: started in the millisecond the pid was reused, it may still be the root's.
  return { pid: 9_102, ppid, name: 'git.exe', creationTimeMs: REUSED_PID_CREATED_MS }
}

// A refused kill of a reused pid proves the root ended; the writer's fences must not wait for the unrelated process to exit,
// nor for an undated child row this user cannot open.
it('ends an abandoned writer once its pid names a different process, without signaling it', async () => {
  const { terminated, rawKill } = await abandonWriterOnReusedPid({
    table: (pid) => [occupantRow(pid), { ...originalChildRow(pid), creationTimeMs: undefined }]
  })

  expect(terminated()).toBe(true)
  expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  expect(rawKill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([])
  expect(root?.exitCode ?? root?.signalCode).toBeNull()
  rawKill.mockRestore()
})

// Git's real git.exe can outlive its cmd shim root; a reused root pid must not retire a still-running writer.
it('keeps an abandoned writer fenced while a child of its original root still runs', async () => {
  let childRuns = true
  const occupantChild = (ppid: number): WindowsProcessIdentityRow => ({
    pid: 9_101,
    ppid,
    name: 'conhost.exe',
    creationTimeMs: REUSED_PID_CREATED_MS + 1
  })
  const { terminated, rawKill } = await abandonWriterOnReusedPid({
    table: (pid) => [
      occupantRow(pid),
      occupantChild(pid),
      ...(childRuns ? [originalChildRow(pid)] : [])
    ]
  })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(terminated()).toBe(false)

  childRuns = false
  await vi.advanceTimersByTimeAsync(30_000)
  expect(terminated()).toBe(true)
  expect(rawKill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([])
  rawKill.mockRestore()
})

// The native scan lists processes before reading their creation times, so one scan can see the pid already reused
// yet miss a child the root started just before exiting; only a scan begun after the reuse was seen lists every survivor.
it('takes child membership only from a scan that starts after the pid was seen reused', async () => {
  vi.mocked(readOrcaChromiumProcessPids).mockReturnValue(null)
  let world: 'root-alive' | 'reused' | 'child-exited' = 'root-alive'
  const { terminated, rawKill } = await abandonWriterOnReusedPid({
    creationTimeAtPid: () =>
      world === 'root-alive' ? BOUND_ROOT_CREATED_MS : REUSED_PID_CREATED_MS,
    table: (pid) => {
      if (world === 'root-alive') {
        // Listed while the root ran childless; it then started git.exe and exited before its pid's time was read.
        world = 'reused'
        return [occupantRow(pid)]
      }
      return world === 'reused' ? [occupantRow(pid), originalChildRow(pid)] : [occupantRow(pid)]
    }
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(terminated()).toBe(false)

  world = 'reused'
  await vi.advanceTimersByTimeAsync(120_000)
  expect(terminated()).toBe(false)

  world = 'child-exited'
  await vi.advanceTimersByTimeAsync(30_000)
  expect(terminated()).toBe(true)
  expect(rawKill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([])
  rawKill.mockRestore()
})

// Only a readable, different creation time is proof; anything unreadable or contradictory keeps the fence.
it('keeps an abandoned writer fenced when its pid identity cannot be verified', async () => {
  const unverifiable: ReusedPidWorld[] = [
    { table: (pid) => [occupantRow(pid)], creationTimeAtPid: () => null },
    { table: (pid) => [occupantRow(pid)], boundCreationTimeMs: null },
    {
      table: () => {
        throw new Error('windows process table is unreadable')
      }
    },
    { table: (pid) => [{ ...occupantRow(pid), creationTimeMs: BOUND_ROOT_CREATED_MS }] }
  ]
  for (const world of unverifiable) {
    const { terminated, rawKill } = await abandonWriterOnReusedPid(world)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(terminated()).toBe(false)
    rawKill.mockRestore()
    root?.kill('SIGKILL')
    vi.useRealTimers()
  }
})

// No real process can hold this pid, so signal 0 always reports it gone (ESRCH).
const EXITED_ROOT_PID = 2_147_483_644

// ESRCH on a cmd shim root says nothing of its git.exe; only dated children started before the end (plus clock slack) hold the fence.
it('keeps an abandoned writer fenced while a child of its exited root still runs', async () => {
  let childRuns = true
  const childCreatedMs = Date.now() + 500
  const laterOccupantChildCreatedMs = Date.now() + 60_000
  const terminated = await abandonFencedWriter(EXITED_ROOT_PID, (pid) => [
    { pid: 972, ppid: pid, name: 'winlogon.exe' },
    { pid: 9_104, ppid: pid, name: 'gpg-agent.exe', creationTimeMs: laterOccupantChildCreatedMs },
    ...(childRuns ? [{ ...originalChildRow(pid), creationTimeMs: childCreatedMs }] : [])
  ])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(terminated()).toBe(false)

  childRuns = false
  await vi.advanceTimersByTimeAsync(30_000)
  expect(terminated()).toBe(true)
})

// Without a bound creation time ESRCH alone ends the wait; an unreadable table keeps the fence.
it('lets ESRCH alone end an abandoned writer without a bound creation time, but never with an unreadable table', async () => {
  const unbounded = await abandonFencedWriter(
    EXITED_ROOT_PID,
    (pid) => [originalChildRow(pid)],
    null
  )
  expect(unbounded()).toBe(true)

  const unreadable = await abandonFencedWriter(EXITED_ROOT_PID, () => {
    throw new Error('windows process table is unreadable')
  })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(unreadable()).toBe(false)
})

// After ESRCH the pid may pass to a process this user cannot open; its unreadable identity must not keep the fence once the child is gone.
it('ends an abandoned writer whose exited root pid later names an unopenable process', async () => {
  const realKill = process.kill.bind(process)
  let probeError = 'ESRCH'
  const rawKill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === EXITED_ROOT_PID) {
      throw Object.assign(new Error(`kill ${probeError}`), { code: probeError })
    }
    return realKill(pid, signal)
  })
  let childRuns = true
  const childCreatedMs = Date.now() + 500
  const terminated = await abandonFencedWriter(EXITED_ROOT_PID, (pid) =>
    childRuns ? [{ ...originalChildRow(pid), creationTimeMs: childCreatedMs }] : []
  )
  expect(terminated()).toBe(false)

  probeError = 'EPERM'
  childRuns = false
  await vi.advanceTimersByTimeAsync(30_000)
  expect(terminated()).toBe(true)
  rawKill.mockRestore()
})

// STA-20466: a queued worker taskkill (!killer.pid) whose native or worker root already exited must not rerun on main.
it('does not rerun taskkill on main when worker dies before spawn and native root already exited', async () => {
  const realRoot = await startRoot()
  const exitedNative = new ChildProcess()
  Object.defineProperty(exitedNative, 'pid', { value: realRoot.pid, configurable: true })
  vi.spyOn(exitedNative, 'kill').mockReturnValue(true)

  const walker = launchWorkerTaskkill()
  // killer.pid stays undefined (queued taskkill never spawned before worker died).
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(exitedNative)

  // Root exits before the worker crashes; its PID is still live (simulating immediate PID reuse by a non-Chromium process).
  Object.defineProperty(exitedNative, 'exitCode', { value: 0, configurable: true })
  exitedNative.emit('exit', 0, null)

  vi.mocked(spawn).mockClear()
  walker.emit('error', abandonedWorkerError())
  await Promise.resolve()
  await Promise.resolve()
  await stopped

  expect(spawn).not.toHaveBeenCalled()
})

it('does not rerun taskkill on main when worker dies before spawn and worker root already exited', async () => {
  const realRoot = await startRoot()
  const workerChild = new WorkerThreadChildProcess(11, () => true)
  workerChild.pid = realRoot.pid
  vi.spyOn(workerChild, 'kill').mockReturnValue(true)

  const walker = launchWorkerTaskkill()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const stopped = killSpawnedCommandTree(workerChild)

  workerChild.exitCode = 0
  workerChild.emit('exit', 0, null)

  vi.mocked(spawn).mockClear()
  walker.emit('error', abandonedWorkerError())
  await Promise.resolve()
  await Promise.resolve()
  await stopped

  expect(spawn).not.toHaveBeenCalled()
})

it('refuses abandoned-worker numeric taskkill when creationTimeMs was never bound', async () => {
  const realRoot = await startRoot()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const workerChild = new WorkerThreadChildProcess(21, () => false)
  workerChild.receive({ type: 'spawn', id: 21, pid: realRoot.pid })
  expect(workerChild.creationTimeMs).toBeUndefined()

  vi.mocked(spawn).mockClear()
  vi.mocked(spawnProcessOnWorkerThread).mockClear()
  await expect(killAbandonedWorkerChildTree(workerChild)).resolves.toBe(false)
  expect(spawn).not.toHaveBeenCalled()
  expect(spawnProcessOnWorkerThread).not.toHaveBeenCalled()
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
})

it('forwards treeRoots identity to worker taskkill and resolves false when dequeue rejects', async () => {
  const realRoot = await startRoot()
  const boundMs = 1_700_000_000_004
  vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === realRoot.pid ? boundMs : null
  )
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const workerChild = new WorkerThreadChildProcess(22, () => false)
  workerChild.receive({ type: 'spawn', id: 22, pid: realRoot.pid, creationTimeMs: boundMs })
  const walker = launchWorkerTaskkill()
  const pending = killAbandonedWorkerChildTree(workerChild)
  await vi.waitFor(() => expect(spawnProcessOnWorkerThread).toHaveBeenCalledTimes(1))
  expect(spawnProcessOnWorkerThread).toHaveBeenLastCalledWith(
    expect.objectContaining({ treeRoots: [{ pid: realRoot.pid, creationTimeMs: boundMs }] })
  )
  walker.receive({
    type: 'spawn-error',
    id: 1,
    error: { message: 'Tree root identity changed' }
  })
  await expect(pending).resolves.toBe(false)
  expect(realRoot.exitCode ?? realRoot.signalCode).toBeNull()
})

it('binds native root creationTimeMs on worker taskkill and cancels queued walk on exit', async () => {
  const nativeRoot = await startRoot()
  const boundMs = 1_700_000_000_005
  vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === nativeRoot.pid ? boundMs : null
  )
  const walker = launchWorkerTaskkill()
  const cancelPending = vi.spyOn(walker, 'cancelPendingSpawn')
  const stopped = startStopOnWindows(nativeRoot)
  expect(spawnProcessOnWorkerThread).toHaveBeenLastCalledWith(
    expect.objectContaining({ treeRoot: { pid: nativeRoot.pid, creationTimeMs: boundMs } })
  )
  const rootExit = once(nativeRoot, 'exit')
  nativeRoot.kill('SIGKILL')
  await rootExit
  expect(cancelPending).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(2_000)
  await stopped
})

it('settles surviving batched child true and dropped child false when worker filters treeRoots', async () => {
  const firstRoot = await startRoot()
  const secondRoot = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
    stdio: 'ignore'
  })
  try {
    await once(secondRoot, 'spawn')
    vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
    vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
      pid === firstRoot.pid ? 1_001 : pid === secondRoot.pid ? 2_002 : null
    )
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const firstChild = new WorkerThreadChildProcess(31, () => false)
    firstChild.receive({ type: 'spawn', id: 31, pid: firstRoot.pid, creationTimeMs: 1_001 })
    const secondChild = new WorkerThreadChildProcess(32, () => false)
    secondChild.receive({ type: 'spawn', id: 32, pid: secondRoot.pid, creationTimeMs: 2_002 })
    const walker = launchWorkerTaskkill()
    vi.mocked(spawnProcessOnWorkerThread).mockClear()
    const firstPending = killAbandonedWorkerChildTree(firstChild)
    const secondPending = killAbandonedWorkerChildTree(secondChild)
    await vi.waitFor(() => expect(spawnProcessOnWorkerThread).toHaveBeenCalledTimes(1))
    walker.receive({
      type: 'spawn',
      id: 1,
      pid: 99_999,
      droppedTreeRootPids: [firstRoot.pid ?? -1]
    })
    walker.emit('close', 0)
    await expect(firstPending).resolves.toBe(false)
    await expect(secondPending).resolves.toBe(true)
  } finally {
    secondRoot.kill('SIGKILL')
  }
})
