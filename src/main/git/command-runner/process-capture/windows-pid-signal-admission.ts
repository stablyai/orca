import type { ChildProcess } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { admitSelfInitiatedTreeKill } from '../../../pty/process-retirement/own-chromium-tree-kill-guard'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../../../windows/windows-process-table'
import { WorkerThreadChildProcess } from '../../../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadChildSpec } from '../../../worker-thread-child-process/worker-thread-child-process-protocol'

export type StoppedCommandChild = Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'> &
  Pick<EventEmitter, 'once' | 'off'>

export type TrackedWindowsPidTarget = {
  pid: number
  /** Windows creation time captured on the worker at spawn (or lazily in startTreeKill if omitted); null means capture failed despite native support. */
  creationTimeMs?: number | null
}

export type BatchTaskkillOutcome = 'ended' | 'failed' | 'refused'
export type BatchTaskkillResult = { ended: boolean; droppedPids?: readonly number[] }

type TaskkillBatch = {
  targets: Map<number, TrackedWindowsPidTarget>
  waiters: { pids: number[]; resolve: (outcome: BatchTaskkillOutcome) => void }[]
}

/** True only on ESRCH so mutation-fence polling never releases early on EPERM or transient errors. */
export function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'
  }
}

/** True only when signal-0 succeeds; ESRCH, EPERM, and any transient probe denial fail closed before signaling. */
export function processIsLive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function admitTreeKillPid(pid: number, site = 'git-command-tree-kill'): boolean {
  return admitSelfInitiatedTreeKill({ pid, site, scope: 'win-taskkill-tree' })
}

/** Lazily binds a live worker child's Windows creation time before worker loss if spawn did not capture it. */
export function bindWorkerRootCreationTime(
  child: Pick<ChildProcess, 'pid'>
): number | null | undefined {
  if (!(child instanceof WorkerThreadChildProcess) || !child.pid) {
    return undefined
  }
  if (child.creationTimeMs === undefined && isWindowsProcessStartTimeAvailable()) {
    child.creationTimeMs = readWindowsProcessCreationTime(child.pid)
  }
  return child.creationTimeMs
}

export function readBoundCreationTime(
  child?: Pick<ChildProcess, 'pid'>
): number | null | undefined {
  return child instanceof WorkerThreadChildProcess ? child.creationTimeMs : undefined
}

/** Verifies `pid` still identifies the same Windows process instance whenever creation-time binding is available. */
export function matchesBoundWindowsIdentity(
  pid: number,
  expectedCreationTimeMs?: number | null
): boolean {
  if (expectedCreationTimeMs === null) {
    return false
  }
  if (expectedCreationTimeMs !== undefined) {
    return readWindowsProcessCreationTime(pid) === expectedCreationTimeMs
  }
  return true
}

export function childHasExited(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null
}

export function liveWorkerRootPid(root?: StoppedCommandChild): number | null {
  const live = root instanceof WorkerThreadChildProcess && !root.closed && !childHasExited(root)
  return live ? root.pid || null : null
}

export function killFallbackRoot(root: StoppedCommandChild, pidOffLimits = false): void {
  try {
    if (root.kill() || pidOffLimits) {
      return
    }
  } catch {
    // Windows can throw EBADF on a closed child handle. Never retry it by PID.
    return
  }
  const pid = liveWorkerRootPid(root)
  // A dead worker reports no exit, so this pid may be gone or reused; raw-kill only a live, identity-matched, admitted one.
  if (
    pid &&
    canSignalNumericPid(
      { pid, creationTimeMs: readBoundCreationTime(root) },
      'git-command-tree-kill-fallback'
    )
  ) {
    try {
      process.kill(pid)
    } catch {
      /* already gone */
    }
  }
}

/** Full numeric-PID authorization before any Windows PID-addressed kill (taskkill or raw process.kill). */
export function canSignalNumericPid(
  target: TrackedWindowsPidTarget,
  site = 'git-command-tree-kill'
): boolean {
  return (
    processIsLive(target.pid) &&
    matchesBoundWindowsIdentity(target.pid, target.creationTimeMs) &&
    admitTreeKillPid(target.pid, site)
  )
}

export function mergeTrackedWindowsPidTarget(
  existing: TrackedWindowsPidTarget | undefined,
  incoming: TrackedWindowsPidTarget
): TrackedWindowsPidTarget {
  if (!existing) {
    return incoming
  }
  if (existing.creationTimeMs === null || incoming.creationTimeMs === null) {
    return { pid: incoming.pid, creationTimeMs: null }
  }
  if (existing.creationTimeMs === undefined) {
    return incoming
  }
  if (
    incoming.creationTimeMs === undefined ||
    existing.creationTimeMs === incoming.creationTimeMs
  ) {
    return existing
  }
  // Conflicting creation times for the same PID mean at least one refers to a reused instance; fail closed.
  return { pid: incoming.pid, creationTimeMs: null }
}

/** Decides whether an abandoned worker taskkill may rerun on main without risking a reused PID. */
export function assessAbandonedTaskkillRerun(
  root: StoppedCommandChild | undefined,
  killerPid: number | undefined
): 'rerun' | 'off-limits' | 'skip' {
  const liveRootPid = liveWorkerRootPid(root)
  const rootTarget =
    liveRootPid !== null ? { pid: liveRootPid, creationTimeMs: readBoundCreationTime(root) } : null
  const rootExited =
    root !== undefined &&
    (childHasExited(root) || (root instanceof WorkerThreadChildProcess && root.closed))
  if (
    !rootExited &&
    (!killerPid || rootTarget !== null) &&
    (rootTarget === null || canSignalNumericPid(rootTarget, 'git-command-tree-kill'))
  ) {
    return 'rerun'
  }
  return liveRootPid !== null ? 'off-limits' : 'skip'
}

/** Carries verified root identity across the worker queue so dequeue re-checks creation time or live handle. */
export function buildWorkerTaskkillSpec(
  program: string,
  args: string[],
  targets: readonly TrackedWindowsPidTarget[],
  root?: StoppedCommandChild
): WorkerThreadChildSpec {
  if (root instanceof WorkerThreadChildProcess) {
    const [first] = targets
    return first
      ? {
          program,
          args,
          treeRoot: { id: root.id, pid: first.pid, creationTimeMs: first.creationTimeMs }
        }
      : { program, args }
  }
  if (root) {
    const [first] = targets
    if (first && isWindowsProcessStartTimeAvailable()) {
      const creationTimeMs =
        first.creationTimeMs !== undefined
          ? first.creationTimeMs
          : readWindowsProcessCreationTime(first.pid)
      return { program, args, treeRoot: { pid: first.pid, creationTimeMs } }
    }
    return { program, args }
  }
  return {
    program,
    args,
    treeRoots: targets.map(({ pid, creationTimeMs }) => ({ pid, creationTimeMs }))
  }
}

/** Shares one taskkill per host per turn, re-verifying liveness, creation time, and admission across the microtask gap. */
export function createTaskkillBatcher(
  runBatch: (targets: TrackedWindowsPidTarget[], onWorker: boolean) => Promise<BatchTaskkillResult>
): (
  targets: readonly TrackedWindowsPidTarget[],
  onWorker: boolean
) => Promise<BatchTaskkillOutcome> {
  const batches = new Map<boolean, TaskkillBatch>()
  return (targets, onWorker) => {
    let batch = batches.get(onWorker)
    if (!batch) {
      const collected = new Map<number, TrackedWindowsPidTarget>()
      const waiters: TaskkillBatch['waiters'] = []
      batch = { targets: collected, waiters }
      batches.set(onWorker, batch)
      queueMicrotask(() => {
        batches.delete(onWorker)
        const admitted: TrackedWindowsPidTarget[] = []
        const admittedPids = new Set<number>()
        for (const target of collected.values()) {
          if (canSignalNumericPid(target, 'git-command-tree-kill')) {
            admitted.push(target)
            admittedPids.add(target.pid)
          }
        }
        const settle = ({ ended, droppedPids }: BatchTaskkillResult): void => {
          const dropped = droppedPids?.length ? new Set(droppedPids) : undefined
          for (const waiter of waiters) {
            const allRan = waiter.pids.every((pid) => admittedPids.has(pid) && !dropped?.has(pid))
            waiter.resolve(allRan ? (ended ? 'ended' : 'failed') : 'refused')
          }
        }
        if (admitted.length === 0) {
          settle({ ended: false })
          return
        }
        void runBatch(admitted, onWorker).then(settle)
      })
    }
    const pids: number[] = []
    for (const target of targets) {
      pids.push(target.pid)
      batch.targets.set(
        target.pid,
        mergeTrackedWindowsPidTarget(batch.targets.get(target.pid), target)
      )
    }
    return new Promise<BatchTaskkillOutcome>((resolve) => {
      batch.waiters.push({ pids, resolve })
    })
  }
}
