import { spawn, type ChildProcess } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import {
  WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS,
  WINDOWS_TASKKILL_DEADLINE_MS
} from '@orca/process-host/windows-tree-kill'
import {
  canSpawnOnWorkerThread,
  isAbandonedWorkerChildError,
  spawnProcessOnWorkerThread,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'

const WINDOWS_TREE_KILL_WAIT_MS = 2_000

// Tree kills a dying worker leaves in one turn share one taskkill per host and wait, so main pays at most one launch.
type TaskkillBatchEntry = { pids: readonly number[]; root?: TaskkillRoot }
type TaskkillBatchRun = { ran: ReadonlySet<TaskkillBatchEntry>; ended: boolean }
const taskkillBatches = new Map<
  string,
  { entries: TaskkillBatchEntry[]; run: Promise<TaskkillBatchRun> }
>()

/** The root whose tree a taskkill ends; once it exits, its pid may name another process. */
export type TaskkillRoot = Pick<ChildProcess, 'exitCode' | 'signalCode'> & {
  once(event: 'exit', listener: () => void): unknown
  off(event: 'exit', listener: () => void): unknown
}

export function batchTaskkill(
  pids: readonly number[],
  onWorker: boolean,
  waitMs = WINDOWS_TREE_KILL_WAIT_MS,
  root?: TaskkillRoot
): Promise<boolean> {
  const key = `${onWorker}:${waitMs}`
  let batch = taskkillBatches.get(key)
  if (!batch) {
    const entries: TaskkillBatchEntry[] = []
    const run = new Promise<TaskkillBatchRun>((resolve) => {
      queueMicrotask(() => {
        taskkillBatches.delete(key)
        // A root that exited while batched may have freed its pid for reuse; it is dropped, not walked.
        const ran = new Set(
          entries.filter((entry) => !entry.root || !childProcessHasExited(entry.root))
        )
        if (ran.size === 0) {
          resolve({ ran, ended: false })
          return
        }
        const batched = new Set([...ran].flatMap((entry) => entry.pids))
        void runTaskkill([...batched], onWorker, waitMs).then((ended) => resolve({ ran, ended }))
      })
    })
    batch = { entries, run }
    taskkillBatches.set(key, batch)
  }
  const entry: TaskkillBatchEntry = { pids, root }
  batch.entries.push(entry)
  return batch.run.then(({ ran, ended }) => ended && ran.has(entry))
}

/** Taskkill for live pid trees outside Git. One bound to its root's handle may queue on the process worker, which withdraws it
 * if the root exits first; a pid-only kill starts inline, since nothing could recheck its pid after a queue wait. A root that
 * lives on the process worker is checked there as the taskkill is dequeued, and is never killed from main by its pid. */
export function runWindowsTaskkill(
  pids: number[],
  waitMs: number,
  root?: TaskkillRoot
): Promise<boolean> {
  return runTaskkill(pids, root !== undefined && canSpawnOnWorkerThread(), waitMs, root)
}

/** The Git child whose tree a taskkill walks; it is killed only once that walk fails. */
type WalkRoot = Pick<ChildProcess, 'kill'> & {
  once(event: 'exit', listener: () => void): unknown
  off(event: 'exit', listener: () => void): unknown
}

/** True when taskkill reported every tree ended within its wait. Never started once `root` has exited.
 * A walk with a `walkRoot` may outlive that wait; the walk root is killed only once the walk fails, since
 * killing it mid-walk strands the descendants not yet reached. */
export function runTaskkill(
  pids: number[],
  onWorker = canSpawnOnWorkerThread(),
  waitMs = WINDOWS_TREE_KILL_WAIT_MS,
  root?: TaskkillRoot,
  walkRoot?: WalkRoot
): Promise<boolean> {
  return new Promise((resolve) => {
    const prove = (ended: boolean): void => {
      resolve(ended)
      if (!ended) {
        walkRoot?.kill()
      }
    }
    // Only the worker holding this root's handle can tell its pid still names it.
    const workerRoot = root instanceof WorkerThreadChildProcess ? root : undefined
    if ((root && childProcessHasExited(root)) || (workerRoot && !onWorker)) {
      prove(false)
      return
    }
    const taskkill = windowsSystem32Binary('taskkill.exe')
    const args = [...pids.flatMap((pid) => ['/pid', String(pid)]), '/t', '/f']
    let killer: ChildProcess | WorkerThreadChildProcess
    // Read by the worker as it dequeues the launch, ahead of any cancel still in flight.
    const withdrawWhenSet = onWorker && root ? new Int32Array(new SharedArrayBuffer(4)) : undefined
    try {
      if (onWorker) {
        // Process creation blocks its thread on Windows; keep cleanup off main like the Git it ends.
        killer = spawnProcessOnWorkerThread(
          { program: taskkill, args, withdrawWhenSet },
          workerRoot
        )
        killer.stdin.end()
        killer.discardOutput()
      } else {
        const native = spawn(taskkill, args, { stdio: 'ignore', windowsHide: true })
        if (!native || typeof native.unref !== 'function') {
          prove(false)
          return
        }
        native.unref()
        killer = native
      }
    } catch {
      prove(false)
      return
    }
    let walking = true
    const timers: NodeJS.Timeout[] = []
    // A queued taskkill whose root exits is withdrawn: by its turn, the root's pid may name another process.
    const withdraw = (): void => {
      if (withdrawWhenSet) {
        Atomics.store(withdrawWhenSet, 0, 1)
      }
      if (killer instanceof WorkerThreadChildProcess && killer.pid === undefined) {
        killer.cancelPendingSpawn()
      }
    }
    // Once the walk root exits Windows may reuse its pid, so a walk still running is ended shortly after.
    const onWalkRootExit = (): void => after(WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS, abandonWalk)
    const stopWalking = (): void => {
      walking = false
      timers.forEach(clearTimeout)
      root?.off('exit', withdraw)
      walkRoot?.off('exit', onWalkRootExit)
      killer.removeAllListeners()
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
    if (onWorker) {
      root?.once('exit', withdraw)
    }
    killer.once('error', (error) => {
      // Only a taskkill the worker never created restarts here; one that ran may have freed the PID for reuse.
      if (onWorker && isAbandonedWorkerChildError(error) && !killer.pid && walking) {
        // A lost worker took the root's handle with it, so its pid no longer proves the root.
        if ((root && childProcessHasExited(root)) || workerRoot) {
          finish(false)
          return
        }
        stopWalking()
        void batchTaskkill(pids, false, waitMs, root).then(prove)
        return
      }
      finish(false)
    })
    killer.once('close', (code) => finish(code === 0))
    // Without a walk root's exit to bound it, a walk cannot outlive the wait: its pids may be reused.
    const startWait = (): void => {
      if (walkRoot) {
        after(waitMs, () => resolve(false))
        after(WINDOWS_TASKKILL_DEADLINE_MS, abandonWalk)
      } else {
        after(waitMs, abandonWalk)
      }
    }
    if (onWorker) {
      // As with a native launch, the wait starts once taskkill exists. A queued taskkill is withdrawn once its
      // root exits, and given up shortly after its walk root exits; otherwise the live worker reaches it, and a dead one reruns it from main.
      killer.once('spawn', startWait)
    } else {
      startWait()
    }
    walkRoot?.once('exit', onWalkRootExit)
  })
}
