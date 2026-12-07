import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'
import { waitForProcessExitUntil } from '../provider-process/provider-process-exit-deadline'
import type { WindowsProcessIdentityRow } from './windows-process-table'
import {
  expandWindowsProcessTreeMembers,
  windowsProcessDescendants
} from './windows-process-tree-expansion'
import type {
  WindowsProcessIdentity,
  WindowsProcessTreeSnapshot
} from './windows-process-tree-identity'

export type WindowsTreeSnapshotFailureReason =
  | 'table-unreadable'
  | 'root-pid-reused'
  | 'ambiguous-descendant'
  | 'root-exit-bound-missing'

export type WindowsTreeSnapshotResult =
  | { snapshot: WindowsProcessTreeSnapshot; reason?: undefined }
  | { snapshot: null; reason: WindowsTreeSnapshotFailureReason }

type WindowsTreeLateSnapshotReason =
  | WindowsTreeSnapshotFailureReason
  | 'killed-without-snapshot'
  | 'root-identity-missing'
  | 'members-verified-gone'
  | 'members-still-live'
  | 'verify-unverifiable'

const LATE_VERDICT_REASON: Record<DescendantTreeVerdict, WindowsTreeLateSnapshotReason> = {
  exited: 'members-verified-gone',
  live: 'members-still-live',
  unverifiable: 'verify-unverifiable'
}

export function evaluateBoundedTreeRows(
  rows: readonly WindowsProcessIdentityRow[] | null,
  root: WindowsProcessIdentity,
  resolveBound?: (rows: readonly WindowsProcessIdentityRow[]) => number | null | undefined,
  isProcessInJob?: (pid: number, born: number) => boolean
): WindowsTreeSnapshotResult {
  if (!rows) {
    return { snapshot: null, reason: 'table-unreadable' }
  }
  const bound = resolveBound?.(rows)
  if (bound === null) {
    return { snapshot: null, reason: 'root-exit-bound-missing' }
  }
  const rootReused = rows.some(
    (row) =>
      (row.pid === root.pid && row.creationTimeMs !== root.born) ||
      (bound !== undefined &&
        row.ppid === root.pid &&
        (row.creationTimeMs === undefined || row.creationTimeMs >= bound))
  )
  if (rootReused) {
    return { snapshot: null, reason: 'root-pid-reused' }
  }
  if (bound !== undefined) {
    // Wall-clock bounds cannot authorize kills across backward clock jumps; require job ownership for members.
    const expanded = expandWindowsProcessTreeMembers(
      { root, members: [] },
      rows,
      isProcessInJob,
      bound
    )
    return expanded.incomplete
      ? { snapshot: null, reason: 'ambiguous-descendant' }
      : { snapshot: expanded.snapshot }
  }
  const members = windowsProcessDescendants(rows, root, true)
  return members
    ? { snapshot: { root, members } }
    : { snapshot: null, reason: 'ambiguous-descendant' }
}

export function createWindowsLateSnapshotController(deps: {
  site: string
  forcedExitMs: number
  exited: () => boolean
  rootIdentity?: WindowsProcessIdentity | null
  rootHandleReleasedAtMs?: () => number | null
  wasJobTerminated: () => boolean
  readRootIdentity: (rootPid: number) => WindowsProcessIdentity | null
  snapshotWithBound: (
    root: WindowsProcessIdentity,
    resolveBound?: (rows: readonly WindowsProcessIdentityRow[]) => number | null | undefined
  ) => Promise<WindowsTreeSnapshotResult>
  log?: (event: string, details?: Record<string, unknown>) => void
}) {
  let snapshotIsLate = false
  let lateMembersVerifiedGone = false
  let killedWithoutSnapshot = false
  let rootPidReused = false
  let lateCapture: Promise<WindowsProcessTreeSnapshot | null> | null = null
  let pendingLateLog = false

  const rootIdentityFor = (rootPid: number): WindowsProcessIdentity | null =>
    deps.rootIdentity && deps.rootIdentity.pid === rootPid ? deps.rootIdentity : null
  const readReleaseBound = (): number | null => {
    const value = deps.rootHandleReleasedAtMs?.() ?? null
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
  }
  const killedBeforeSnapshot = (): boolean => killedWithoutSnapshot || deps.wasJobTerminated()
  const refusalFor = (rootPid: number | undefined): WindowsTreeLateSnapshotReason | null =>
    killedBeforeSnapshot()
      ? 'killed-without-snapshot'
      : rootPid === undefined || !rootIdentityFor(rootPid)
        ? 'root-identity-missing'
        : rootPidReused
          ? 'root-pid-reused'
          : readReleaseBound() === null
            ? 'root-exit-bound-missing'
            : null
  const logLate = (
    pid: number,
    outcome: DescendantTreeVerdict,
    reason: WindowsTreeLateSnapshotReason,
    memberCount?: number
  ): void =>
    deps.log?.('windows-tree-late-snapshot', {
      site: deps.site,
      pid,
      outcome,
      reason,
      ...(memberCount !== undefined && { memberCount })
    })
  const markLate = (): void => {
    snapshotIsLate = true
    lateMembersVerifiedGone = false
    pendingLateLog = true
  }

  return {
    readReleaseBound,
    markKillAttempted(hasTree: boolean): void {
      killedWithoutSnapshot ||= !hasTree
    },
    isRefused: (rootPid: number | undefined): boolean => refusalFor(rootPid) !== null,
    isUnobservable: (
      rootPid: number | undefined,
      hasTree: boolean,
      hasRootExit: boolean
    ): boolean =>
      deps.exited() &&
      (!hasRootExit ||
        (hasTree ? snapshotIsLate && lateMembersVerifiedGone : refusalFor(rootPid) !== null)),
    async snapshotBeforeKill(rootPid: number): Promise<WindowsProcessTreeSnapshot | null> {
      const root = rootIdentityFor(rootPid) ?? deps.readRootIdentity(rootPid)
      let late = false
      const captured = root
        ? await deps.snapshotWithBound(root, (rows) => {
            // Root exited and vanished before the read completed; require the handle-release bound.
            late =
              deps.exited() &&
              !rows.some((r) => r.pid === root.pid && r.creationTimeMs === root.born)
            return late ? readReleaseBound() : undefined
          })
        : null
      rootPidReused ||= captured?.reason === 'root-pid-reused'
      if (captured?.snapshot && late) {
        markLate()
      }
      return captured?.snapshot ?? null
    },
    async captureLate(
      rootPid: number,
      rootExit: Promise<void>
    ): Promise<WindowsProcessTreeSnapshot | null> {
      const refused = refusalFor(rootPid)
      const root = rootIdentityFor(rootPid)
      if (refused || !root) {
        logLate(rootPid, 'unverifiable', refused ?? 'root-identity-missing')
        return null
      }
      return (lateCapture ??= (async () => {
        try {
          await waitForProcessExitUntil(rootExit, deps.forcedExitMs)
          const bound = readReleaseBound()
          const captured =
            bound === null
              ? { snapshot: null, reason: 'root-exit-bound-missing' as const }
              : killedBeforeSnapshot()
                ? null
                : await deps.snapshotWithBound(root, () => bound)
          if (!captured || killedBeforeSnapshot()) {
            logLate(root.pid, 'unverifiable', 'killed-without-snapshot')
            return null
          }
          if (!captured.snapshot) {
            rootPidReused ||= captured.reason === 'root-pid-reused'
            logLate(root.pid, 'unverifiable', captured.reason)
            return null
          }
          markLate()
          return captured.snapshot
        } finally {
          lateCapture = null
        }
      })())
    },
    finalizeVerdict(
      rootPid: number,
      rawVerdict: DescendantTreeVerdict,
      memberCount: number,
      expansionLost: boolean,
      terminateJob?: () => boolean
    ): DescendantTreeVerdict {
      if (!snapshotIsLate) {
        if (rawVerdict === 'exited' && !expansionLost) {
          terminateJob?.()
          return 'exited'
        }
        return rawVerdict === 'exited' ? 'unverifiable' : rawVerdict
      }
      // A late walk misses grandchildren whose parent already exited, so it cannot prove full exit.
      const verdict: DescendantTreeVerdict = rawVerdict === 'exited' ? 'unverifiable' : rawVerdict
      lateMembersVerifiedGone = rawVerdict === 'exited'
      if (rawVerdict === 'exited' && !expansionLost) {
        terminateJob?.()
      }
      if (pendingLateLog) {
        pendingLateLog = false
        logLate(rootPid, verdict, LATE_VERDICT_REASON[rawVerdict], memberCount)
      }
      return verdict
    }
  }
}
