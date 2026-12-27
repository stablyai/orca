import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'
import { waitForProcessExitUntil } from '../provider-process/provider-process-exit-deadline'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  windowsProcessTreeAddon,
  type WindowsProcessIdentityRow
} from './windows-process-table'
import { expandWindowsProcessTreeMembers } from './windows-process-tree-expansion'
import {
  createWindowsLateSnapshotController,
  evaluateBoundedTreeRows,
  type WindowsTreeSnapshotResult
} from './windows-process-tree-late-snapshot'

export { windowsProcessDescendants } from './windows-process-tree-expansion'

/** A process told apart from later holders of its pid by its creation time. */
export type WindowsProcessIdentity = { pid: number; born: number }

export type WindowsProcessTreeSnapshot = {
  root: WindowsProcessIdentity
  members: readonly WindowsProcessIdentity[]
  /** Descendants seen under already-exited tree processes; verified for exit, never signalled. */
  observed?: readonly WindowsProcessIdentity[]
}

const readIdentityTable = (): Promise<WindowsProcessIdentityRow[] | null> =>
  readWindowsProcessIdentityTableFresh().catch(() => null)

const readRootIdentity = (pid: number): WindowsProcessIdentity | null => {
  const born = readWindowsProcessCreationTime(pid)
  return born === null ? null : { pid, born }
}

const snapshotTreeWithBound = async (
  root: WindowsProcessIdentity,
  resolveBound?: (rows: readonly WindowsProcessIdentityRow[]) => number | null | undefined,
  isProcessInJob?: (pid: number, born: number) => boolean
): Promise<WindowsTreeSnapshotResult> =>
  evaluateBoundedTreeRows(await readIdentityTable(), root, resolveBound, isProcessInJob)

/** Snapshots descendants of `(pid, born)`; fails closed on unreadable table, PID reuse, or unknown age. */
export const snapshotWindowsProcessTreeByIdentity = (
  root: WindowsProcessIdentity,
  rootHandleReleasedAtMs?: number,
  isProcessInJob?: (pid: number, born: number) => boolean
) => snapshotTreeWithBound(root, () => rootHandleReleasedAtMs, isProcessInJob)

/** Call while the root's handle is held, so its pid is still its own. Null when unreadable. */
export async function snapshotWindowsProcessTree(
  rootPid: number
): Promise<WindowsProcessTreeSnapshot | null> {
  const root = readRootIdentity(rootPid)
  return root ? (await snapshotWindowsProcessTreeByIdentity(root)).snapshot : null
}

const isProcessIdentityLive = (pid: number, born: number): boolean =>
  readRootIdentity(pid)?.born === born

/** Ends each member still running as itself through a creation-time-verified handle. */
export function terminateWindowsProcessTreeMembers(snapshot: WindowsProcessTreeSnapshot): boolean {
  const terminate = windowsProcessTreeAddon()?.terminateProcessByIdentity
  if (typeof terminate !== 'function') {
    return false
  }
  let terminatedAny = false
  for (const { pid, born } of snapshot.members) {
    terminatedAny = terminate(pid, born) || terminatedAny
  }
  return terminatedAny
}

export type WindowsProcessTreeJobControls = {
  holds: (pid: number) => boolean
  terminate: () => boolean
  wasTerminated: () => boolean
}

const WINDOWS_CLOSE_SNAPSHOT_MS = 200
const WINDOWS_TERMINATED_VERIFY_DELAY_MS = 50
const WINDOWS_PRE_KILL_EXPAND_ATTEMPTS = 2

export function createWindowsProcessTreeJudge(input: {
  site: string
  rootExit?: Promise<void>
  forcedExitMs: number
  exited: () => boolean
  terminateTree: (rootPid: number) => Promise<boolean>
  terminateRoot: () => void
  job?: WindowsProcessTreeJobControls
  rootIdentity?: WindowsProcessIdentity | null
  /** Upper bound recorded while the root process handle still held its PID, before CloseHandle. */
  rootHandleReleasedAtMs?: () => number | null
  log?: (event: string, details?: Record<string, unknown>) => void
  onKillDelivered: () => void
}): {
  readonly capturedBeforeEof: boolean
  capture: (rootPid: number) => Promise<void>
  judge: (rootPid: number) => Promise<DescendantTreeVerdict>
  isUnobservable: (rootPid: number | undefined) => boolean
} {
  // A pre-EOF snapshot keeps a command identifiable after its shell exits.
  let tree: WindowsProcessTreeSnapshot | null | undefined
  let capturedBeforeEof = false
  // Retains lost expansion certainty across retries if an earlier job termination severed parent chains.
  let expansionLost = false
  const isProcessInJob = input.job
    ? (pid: number, born: number) => input.job!.holds(pid) && isProcessIdentityLive(pid, born)
    : undefined
  const late = createWindowsLateSnapshotController({
    site: input.site,
    forcedExitMs: input.forcedExitMs,
    exited: input.exited,
    rootIdentity: input.rootIdentity,
    rootHandleReleasedAtMs: input.rootHandleReleasedAtMs,
    wasJobTerminated: () => input.job?.wasTerminated() === true,
    readRootIdentity,
    snapshotWithBound: (root, resolveBound) =>
      snapshotTreeWithBound(root, resolveBound, isProcessInJob),
    log: input.log
  })

  const verifySnapshot = async (rootPid: number): Promise<DescendantTreeVerdict> => {
    const { rootExit } = input
    if (!rootExit) {
      input.job?.terminate()
      return 'unverifiable'
    }
    if (!tree) {
      if (!input.exited()) {
        input.job?.terminate()
        return 'unverifiable'
      }
      tree = await late.captureLate(rootPid, rootExit)
      if (!tree) {
        if (late.isRefused(rootPid)) {
          input.job?.terminate()
        }
        return 'unverifiable'
      }
    }
    if (input.job?.wasTerminated() === true) {
      expansionLost = true
    }
    const deadline =
      capturedBeforeEof && input.exited()
        ? performance.now() + WINDOWS_CLOSE_SNAPSHOT_MS
        : undefined
    const readRows = () =>
      deadline === undefined
        ? readIdentityTable()
        : withTimeout(readIdentityTable(), Math.max(0, deadline - performance.now()), null)
    let releaseBound: number | undefined
    const preKillDeadline = deadline ?? performance.now() + input.forcedExitMs
    let preKillExpanded = false
    for (let attempt = 0; attempt < WINDOWS_PRE_KILL_EXPAND_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        const remaining = preKillDeadline - performance.now()
        if (remaining <= 0) {
          break
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, Math.min(WINDOWS_TERMINATED_VERIFY_DELAY_MS, remaining)).unref?.()
        })
      }
      const preKillRows = await readRows()
      if (!preKillRows) {
        continue
      }
      releaseBound = late.readReleaseBound() ?? undefined
      const expanded = expandWindowsProcessTreeMembers(
        tree,
        preKillRows,
        isProcessInJob,
        releaseBound
      )
      tree = expanded.snapshot
      if (!expanded.incomplete) {
        preKillExpanded = true
        break
      }
    }
    if (!preKillExpanded) {
      // Leave the job and members intact so a retry can expand once the table is readable again.
      await waitForProcessExitUntil(rootExit, Math.max(0, preKillDeadline - performance.now()))
      return 'unverifiable'
    }
    const signalled = new Set<string>()
    const terminatePendingMembers = (snapshot: WindowsProcessTreeSnapshot): boolean => {
      const pending = snapshot.members.filter((m) => !signalled.has(`${m.pid}:${m.born}`))
      for (const m of pending) {
        signalled.add(`${m.pid}:${m.born}`)
      }
      return (
        pending.length > 0 &&
        terminateWindowsProcessTreeMembers({ root: snapshot.root, members: pending })
      )
    }
    // Only end recorded members via TerminateProcess so unrecorded in-job children survive until verified.
    let terminatedAny = terminatePendingMembers(tree)
    // Node reports a just-terminated root's exit asynchronously.
    await waitForProcessExitUntil(rootExit, input.forcedExitMs)
    if (!input.exited()) {
      return 'unverifiable'
    }
    let rows = await readRows()
    if (!rows) {
      return 'unverifiable'
    }
    releaseBound = late.readReleaseBound() ?? undefined
    let rawVerdict = verdictForWindowsProcessTreeRows(tree, rows, false, releaseBound)
    // TerminateProcess is asynchronous; wait briefly for killed processes to leave and reap later children.
    const verifyDeadline = deadline ?? performance.now() + input.forcedExitMs
    while (rawVerdict === 'live') {
      const expanded = expandWindowsProcessTreeMembers(tree, rows, isProcessInJob, releaseBound)
      tree = expanded.snapshot
      const killedNow = !expanded.incomplete && terminatePendingMembers(tree)
      terminatedAny = killedNow || terminatedAny
      const remaining = verifyDeadline - performance.now()
      if (!terminatedAny || remaining <= 0) {
        break
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, Math.min(WINDOWS_TERMINATED_VERIFY_DELAY_MS, remaining)).unref?.()
      })
      rows = await readRows()
      if (!rows) {
        return deadline === undefined ? 'unverifiable' : rawVerdict
      }
      releaseBound = late.readReleaseBound() ?? undefined
      rawVerdict = verdictForWindowsProcessTreeRows(tree, rows, false, releaseBound)
    }
    if (input.job?.wasTerminated() === true) {
      expansionLost = true
    }
    return late.finalizeVerdict(rootPid, rawVerdict, tree.members.length, expansionLost, () =>
      input.job ? input.job.terminate() : false
    )
  }

  const capture = async (rootPid: number) => {
    if (!input.rootExit || input.exited()) {
      return
    }
    // Delete captures before interrupt. Keep those identities and add commands started before EOF.
    if (tree && capturedBeforeEof) {
      const rows = await withTimeout(readIdentityTable(), WINDOWS_CLOSE_SNAPSHOT_MS, null)
      if (rows && !input.exited()) {
        tree = expandWindowsProcessTreeMembers(tree, rows).snapshot
      }
    } else if (tree === undefined) {
      const snapshot = await withTimeout(
        late.snapshotBeforeKill(rootPid),
        WINDOWS_CLOSE_SNAPSHOT_MS,
        null
      )
      if (snapshot) {
        tree = snapshot
        capturedBeforeEof = true
      }
    }
  }

  return {
    capture,
    get capturedBeforeEof() {
      return capturedBeforeEof
    },
    isUnobservable: (rootPid) =>
      late.isUnobservable(rootPid, Boolean(tree), Boolean(input.rootExit)),
    async judge(rootPid) {
      // The root's pid left with it, so only a pre-exit or bounded spawn-identity snapshot reaches its tree.
      if (input.exited()) {
        return verifySnapshot(rootPid)
      }
      if (input.rootExit && tree === undefined) {
        // Only before any kill: one would orphan a member's children out of a later snapshot.
        tree = await late.snapshotBeforeKill(rootPid)
        if (input.exited()) {
          return verifySnapshot(rootPid)
        }
      }
      late.markKillAttempted(Boolean(tree))
      const terminated = await input.terminateTree(rootPid).catch(() => false)
      if (terminated) {
        input.onKillDelivered()
      }
      try {
        input.terminateRoot()
      } catch {
        // Exact-root cleanup cannot retract successful tree termination.
      }
      // Even a successful tree kill can miss a command whose shell exited on EOF.
      return terminated && !capturedBeforeEof ? 'exited' : verifySnapshot(rootPid)
    }
  }
}

function indexBornsByPid(identities: readonly WindowsProcessIdentity[]): Map<number, number[]> {
  const byPid = new Map<number, number[]>()
  for (const { pid, born } of identities) {
    const borns = byPid.get(pid)
    if (!borns) {
      byPid.set(pid, [born])
    } else if (!borns.includes(born)) {
      borns.push(born)
    }
  }
  return byPid
}

/**
 * 'exited' once no member runs (its pid is gone or names a later process) and nothing runs that
 * the root or a member started. The root's own exit is the caller's to prove, unless `withRoot`
 * checks it too. Like taskkill /T, it cannot see a process whose parent was already gone when the
 * snapshot was taken, nor one started after it by a non-member whose own parent has since exited.
 */
export function verdictForWindowsProcessTreeRows(
  snapshot: WindowsProcessTreeSnapshot,
  rows: readonly WindowsProcessIdentityRow[],
  withRoot = false,
  rootHandleReleasedAtMs?: number
): DescendantTreeVerdict {
  const observed = snapshot.observed ?? []
  const parentBorns = indexBornsByPid([snapshot.root, ...snapshot.members, ...observed])
  const memberBorns = withRoot ? parentBorns : indexBornsByPid([...snapshot.members, ...observed])
  const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  let verdict: DescendantTreeVerdict = 'exited'
  for (const { pid, ppid, creationTimeMs: born } of rows) {
    const pidBorns = memberBorns.get(pid)
    const ppidBorns = parentBorns.get(ppid)
    if (pidBorns === undefined && ppidBorns === undefined) {
      continue
    }
    if (born === undefined) {
      // It may be a member or a member's child; nothing here can prove it is not.
      verdict = 'unverifiable'
      continue
    }
    if (pidBorns?.includes(born)) {
      return 'live'
    }
    // A child of a tree process, unless it is older than it or a later holder of its pid started it.
    const holderBorn = listed.get(ppid)
    const rootBound =
      ppid === snapshot.root.pid && holderBorn !== snapshot.root.born
        ? rootHandleReleasedAtMs
        : undefined
    if (
      ppidBorns?.some(
        (parentBorn) =>
          born >= parentBorn &&
          !(holderBorn !== undefined && holderBorn !== parentBorn && born >= holderBorn) &&
          !(parentBorn === snapshot.root.born && rootBound !== undefined && born >= rootBound)
      )
    ) {
      return 'live'
    }
    if (rootBound !== undefined && born === rootBound && born >= snapshot.root.born) {
      // Equal milliseconds cannot separate a root child from a reused PID's child.
      verdict = 'unverifiable'
    }
  }
  return verdict
}

export async function verifyWindowsProcessTreeGone(
  snapshot: WindowsProcessTreeSnapshot,
  withRoot = false,
  rootHandleReleasedAtMs?: number
): Promise<DescendantTreeVerdict> {
  const rows = await readIdentityTable()
  return rows
    ? verdictForWindowsProcessTreeRows(snapshot, rows, withRoot, rootHandleReleasedAtMs)
    : 'unverifiable'
}
