import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi, type MockInstance } from 'vitest'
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

/** A taskkill the process worker hosts; it emits 'spawn' only once the worker reaches it. */
function launchWorkerTaskkill(): WorkerThreadChildProcess {
  const walker = new WorkerThreadChildProcess(1, () => true)
  vi.spyOn(walker, 'kill').mockReturnValue(true)
  vi.mocked(canSpawnOnWorkerThread).mockReturnValueOnce(true)
  vi.mocked(spawnProcessOnWorkerThread).mockReturnValueOnce(walker)
  return walker
}

function abandonedWorkerError(): Error & { code: string } {
  return Object.assign(new Error('Child process worker exited with code 1'), {
    code: WORKER_CHILD_ABANDONED_CODE
  })
}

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
  rawKill: MockInstance<typeof process.kill>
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

function startStopOnWindows(child: ChildProcess): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  return killSpawnedCommandTree(child)
}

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
