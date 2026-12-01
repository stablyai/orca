import { spawn, type ChildProcess } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import {
  WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS,
  WINDOWS_TASKKILL_DEADLINE_MS
} from '@orca/process-host/windows-tree-kill'
import { endAbandonedWorkerGroup } from './abandoned-worker-group-termination'
import { admitSelfInitiatedTreeKill } from '../../../pty/process-retirement/own-chromium-tree-kill-guard'
import {
  canSpawnOnWorkerThread,
  isAbandonedWorkerChildError,
  spawnProcessOnWorkerThread,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'

const WINDOWS_TREE_KILL_WAIT_MS = 2_000
const WORKER_PID_WAIT_MS = 5_000
type StoppedChild = Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'> &
  Pick<EventEmitter, 'once' | 'off'>
type TreeKillHandle = {
  wait: Promise<void>
  settled: Promise<boolean>
}
// One tree kill per worker child: a second could walk a reused PID after the first ended the tree.
// `wait` settles for the caller; `settled` resolves only once the walk (or its fallback) actually ends.
const workerTreeKills = new WeakMap<WorkerThreadChildProcess, TreeKillHandle>()
// Tree kills a dying worker leaves in one turn share one taskkill per host, so main pays at most one launch.
const taskkillBatches = new Map<boolean, { pids: Set<number>; ended: Promise<boolean> }>()

function settledTreeKill(ended: boolean): TreeKillHandle {
  return { wait: Promise.resolve(), settled: Promise.resolve(ended) }
}

function childHasExited(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null
}

function liveWorkerRootPid(root?: StoppedChild): number | null {
  const live = root instanceof WorkerThreadChildProcess && !root.closed && !childHasExited(root)
  return live ? root.pid || null : null
}

function admitTreeKillPid(pid: number, site = 'git-command-tree-kill'): boolean {
  return admitSelfInitiatedTreeKill({ pid, site, scope: 'win-taskkill-tree' })
}

function killFallbackRoot(root: StoppedChild, pidOffLimits = false): void {
  if (root.kill() || pidOffLimits) {
    return
  }
  const pid = liveWorkerRootPid(root)
  // A dead worker reports no exit, so this pid may be gone or reused; raw-kill only an occupied, admitted one.
  if (pid && !processIsGone(pid) && admitTreeKillPid(pid, 'git-command-tree-kill-fallback')) {
    try {
      process.kill(pid)
    } catch {
      /* already gone */
    }
  }
}

function batchTaskkill(pids: readonly number[], onWorker: boolean): Promise<boolean> {
  let batch = taskkillBatches.get(onWorker)
  if (!batch) {
    const collected = new Set<number>()
    const ended = new Promise<boolean>((resolve) => {
      queueMicrotask(() => {
        taskkillBatches.delete(onWorker)
        void runTaskkill([...collected], onWorker).settled.then(resolve)
      })
    })
    batch = { pids: collected, ended }
    taskkillBatches.set(onWorker, batch)
  }
  for (const pid of pids) {
    batch.pids.add(pid)
  }
  return batch.ended
}

/** A dead worker can no longer stop its children; end a still-running Windows tree whose PID it reported. True when the tree ended or its root already had. */
export function killAbandonedWorkerChildTree(
  child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>
): Promise<boolean> {
  const pid = child.pid
  // An exited root's pid may be reused, so it is never killed; its exit is the evidence, even after a failed earlier kill.
  if (process.platform !== 'win32' || !pid || childHasExited(child)) {
    return Promise.resolve(true)
  }
  const started = child instanceof WorkerThreadChildProcess && workerTreeKills.get(child)
  if (started) {
    return started.settled
  }
  if (!admitTreeKillPid(pid)) {
    return Promise.resolve(false)
  }
  const kill = batchTaskkill([pid], canSpawnOnWorkerThread())
  if (child instanceof WorkerThreadChildProcess) {
    workerTreeKills.set(child, { wait: kill.then(() => {}), settled: kill })
  }
  return kill
}

const ABANDONED_ROOT_FIRST_CHECK_MS = 1_000
const ABANDONED_ROOT_MAX_CHECK_MS = 30_000

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'
  }
}

/** Without a proven tree kill, the root's own end stands in for the close a dead worker can't deliver; a reused pid only delays it. */
export function reportWhenAbandonedRootEnds(
  pid: number | undefined,
  proven: Promise<boolean>,
  onTerminated: () => void
): void {
  void proven.then((ended) => {
    if (ended || !pid || processIsGone(pid)) {
      onTerminated()
      return
    }
    // Backs off: a root that outlives the first checks (or a reused pid) costs little while it lasts.
    const checkAfter = (delayMs: number): void => {
      setTimeout(() => {
        if (processIsGone(pid)) {
          onTerminated()
        } else {
          checkAfter(Math.min(delayMs * 2, ABANDONED_ROOT_MAX_CHECK_MS))
        }
      }, delayMs).unref?.()
    }
    checkAfter(ABANDONED_ROOT_FIRST_CHECK_MS)
  })
}

/** Capacity returns at once; termination is reported once the tree kill succeeds or the root is gone.
 * A caller whose lifetime already ends on worker loss (no mutation fence) awaits no proof. */
export function endAbandonedWorkerChild(
  child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>,
  onWorkerLost: (() => void) | undefined,
  onTerminated: () => void,
  lifetimeEndsOnLoss = false,
  ownedPosixGroup = false
): void {
  if (ownedPosixGroup && child instanceof WorkerThreadChildProcess) {
    endAbandonedWorkerGroup(child, onWorkerLost, onTerminated, lifetimeEndsOnLoss)
    return
  }
  onWorkerLost?.()
  const killed = killAbandonedWorkerChildTree(child)
  if (lifetimeEndsOnLoss) {
    onTerminated()
    return
  }
  reportWhenAbandonedRootEnds(child.pid, killed, onTerminated)
}

/** Resolves once the stop is done; a stopped child's own close still reports its termination. */
export function killSpawnedCommandTree(child: StoppedChild): Promise<void> {
  if (!(child instanceof WorkerThreadChildProcess)) {
    return startTreeKill(child).wait
  }
  // Nothing reads a child being stopped; its remaining output stays on the worker.
  child.discardOutput()
  let kill = workerTreeKills.get(child)
  if (!kill) {
    kill = startTreeKill(child)
    workerTreeKills.set(child, kill)
  }
  return kill.wait
}

/** `settled` is true when taskkill proved the tree ended, or the child closed before its PID arrived. */
function startTreeKill(child: StoppedChild): TreeKillHandle {
  const pid = child.pid
  if (!pid && process.platform === 'win32' && child instanceof WorkerThreadChildProcess) {
    return killOnceWorkerReportsPid(child)
  }
  // Windows may reuse the pid after exit while inherited pipes still delay close; a refused walk still permits handle kill.
  if (!pid || process.platform !== 'win32' || childHasExited(child) || !admitTreeKillPid(pid)) {
    child.kill()
    return settledTreeKill(false)
  }
  // Await Windows tree cleanup so shim/WSL descendants cannot outlive their probe.
  return runTaskkill([pid], canSpawnOnWorkerThread(), child)
}

/** `settled` is true when taskkill reported every tree ended. A walk with a root may outlive the caller `wait`;
 * the root is killed only once the walk fails, since killing it mid-walk strands the descendants not yet reached. */
function runTaskkill(pids: number[], onWorker: boolean, root?: StoppedChild): TreeKillHandle {
  const wait = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<boolean>()
  const handle: TreeKillHandle = { wait: wait.promise, settled: settled.promise }
  let rootPidOffLimits = false
  const prove = (ended: boolean): void => {
    wait.resolve()
    settled.resolve(ended)
    if (!ended && root) {
      killFallbackRoot(root, rootPidOffLimits)
    }
  }
  const taskkill = windowsSystem32Binary('taskkill.exe')
  const args = [...pids.flatMap((pid) => ['/pid', String(pid)]), '/t', '/f']
  let killer: ChildProcess | WorkerThreadChildProcess
  try {
    if (onWorker) {
      // Process creation blocks its thread on Windows; keep cleanup off main like the Git it ends.
      killer = spawnProcessOnWorkerThread({ program: taskkill, args })
      killer.stdin.end()
      killer.discardOutput()
    } else {
      const native = spawn(taskkill, args, { stdio: 'ignore', windowsHide: true })
      if (!native || typeof native.unref !== 'function') {
        prove(false)
        return handle
      }
      native.unref()
      killer = native
    }
  } catch {
    prove(false)
    return handle
  }
  let walking = true
  const timers: NodeJS.Timeout[] = []
  // Once the root exits Windows may reuse its pid, so a walk still running is ended shortly after.
  const onRootExit = (): void => after(WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS, abandonWalk)
  const stopWalking = (): void => {
    walking = false
    timers.forEach(clearTimeout)
    killer.removeAllListeners()
    root?.off('exit', onRootExit)
  }
  const finish = (ended: boolean): void => {
    if (walking) {
      stopWalking()
      prove(ended)
    }
  }
  const abandonWalk = (): void => {
    killer.kill()
    finish(false)
  }
  const after = (ms: number, expire: () => void): void => {
    const timer = setTimeout(expire, ms)
    timer.unref?.()
    timers.push(timer)
  }
  killer.once('error', (error) => {
    if (onWorker && isAbandonedWorkerChildError(error) && walking) {
      // Rerun from main if taskkill never started, or if its worker-owned root is still alive so the surviving tree can still be ended.
      const liveRootPid = liveWorkerRootPid(root)
      // A worker root proven gone ends the walk: its pid may be reused, so neither the rerun nor the fallback may signal it.
      const rootGone = liveRootPid !== null && processIsGone(liveRootPid)
      if (
        !rootGone &&
        (!killer.pid || liveRootPid !== null) &&
        // The walk's admission is up to its deadline old; a since-reused root pid could now be own Chromium.
        (liveRootPid === null || admitTreeKillPid(liveRootPid))
      ) {
        stopWalking()
        void batchTaskkill(pids, false).then(prove)
        return
      }
      rootPidOffLimits = liveRootPid !== null
    }
    finish(false)
  })
  killer.once('close', (code) => finish(code === 0))
  // Without a root's exit to bound it, a walk cannot outlive the wait: its pids may be reused.
  const startWait = (): void => {
    if (root) {
      after(WINDOWS_TREE_KILL_WAIT_MS, wait.resolve)
      after(WINDOWS_TASKKILL_DEADLINE_MS, abandonWalk)
    } else {
      after(WINDOWS_TREE_KILL_WAIT_MS, abandonWalk)
    }
  }
  if (onWorker) {
    // As with a native launch, the wait starts once taskkill exists. A queued taskkill is given up only
    // once its root has exited (its pid may be reused); otherwise the live worker reaches it, and a dead one reruns it from main.
    killer.once('spawn', startWait)
  } else {
    startWait()
  }
  root?.once('exit', onRootExit)
  return handle
}

/** The worker created the process but its PID is still in flight; a root-only kill would leave hooks and filters running. */
function killOnceWorkerReportsPid(child: WorkerThreadChildProcess): TreeKillHandle {
  if (child.closed) {
    return settledTreeKill(true)
  }
  // A launch still queued behind others is dropped outright; one already underway reports its PID.
  child.cancelPendingSpawn()
  const wait = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<boolean>()
  let done = false
  const settle = (proven: boolean): void => {
    if (!done) {
      done = true
      clearTimeout(timer)
      wait.resolve()
      settled.resolve(proven)
    }
  }
  const detach = (): void => {
    child.off('spawn', onSpawn)
    child.off('close', onClose)
    child.off('error', onError)
  }
  // A late PID still gets the tree kill, even after the caller stopped waiting for it.
  const onSpawn = (): void => {
    detach()
    clearTimeout(timer)
    // Abandonment after a late PID waits on this kill, not on the PID wait that already gave up.
    const kill = startTreeKill(child)
    workerTreeKills.set(child, kill)
    void kill.wait.then(wait.resolve)
    void kill.settled.then(settle)
  }
  const onClose = (): void => {
    detach()
    settle(true)
  }
  const onError = (error: Error): void => {
    if (isAbandonedWorkerChildError(error)) {
      onClose()
    }
  }
  // Stop waiting without a root kill: one queued behind the spawn could end the root before taskkill walks its tree.
  const timer = setTimeout(wait.resolve, WORKER_PID_WAIT_MS)
  child.on('spawn', onSpawn)
  child.on('close', onClose)
  child.on('error', onError)
  return { wait: wait.promise, settled: settled.promise }
}
