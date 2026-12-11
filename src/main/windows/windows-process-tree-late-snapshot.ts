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

type Row = WindowsProcessIdentityRow
type BoundResolver = (rows: readonly Row[]) => number | null | undefined
type Reason = WindowsTreeSnapshotFailureReason
const fail = (reason: Reason): WindowsTreeSnapshotResult => ({ snapshot: null, reason })

export function evaluateBoundedTreeRows(
  rows: readonly Row[] | null,
  root: WindowsProcessIdentity,
  resolveBound?: BoundResolver,
  isProcessInJob?: (pid: number, born: number) => boolean
): WindowsTreeSnapshotResult {
  const bound = rows ? resolveBound?.(rows) : undefined
  if (!rows || bound === null) {
    return fail(!rows ? 'table-unreadable' : 'root-exit-bound-missing')
  }
  if (
    rows.some(
      (r) =>
        (r.pid === root.pid && r.creationTimeMs !== root.born) ||
        (bound !== undefined &&
          r.ppid === root.pid &&
          (r.creationTimeMs === undefined || r.creationTimeMs >= bound))
    )
  ) {
    return fail('root-pid-reused')
  }
  if (bound !== undefined) {
    const exp = expandWindowsProcessTreeMembers({ root, members: [] }, rows, isProcessInJob, bound)
    return exp.incomplete ? fail('ambiguous-descendant') : { snapshot: exp.snapshot }
  }
  const members = windowsProcessDescendants(rows, root, true)
  return members ? { snapshot: { root, members } } : fail('ambiguous-descendant')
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
    resolveBound?: BoundResolver
  ) => Promise<WindowsTreeSnapshotResult>
  log?: (event: string, details?: Record<string, unknown>) => void
}) {
  const s = { late: false, gone: false, killedNoTree: false, reused: false, logPending: false }
  let lateCapture: Promise<WindowsProcessTreeSnapshot | null> | null = null

  const rootIdentityFor = (pid: number) =>
    deps.rootIdentity?.pid === pid ? deps.rootIdentity : null
  const readReleaseBound = () => {
    const v = deps.rootHandleReleasedAtMs?.() ?? null
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null
  }
  const killedBeforeSnapshot = () => s.killedNoTree || deps.wasJobTerminated()
  const refusalFor = (pid: number | undefined): string | null =>
    killedBeforeSnapshot()
      ? 'killed-without-snapshot'
      : pid === undefined || !rootIdentityFor(pid)
        ? 'root-identity-missing'
        : s.reused
          ? 'root-pid-reused'
          : readReleaseBound() === null
            ? 'root-exit-bound-missing'
            : null
  const logLate = (pid: number, outcome: DescendantTreeVerdict, reason: string, count?: number) =>
    deps.log?.('windows-tree-late-snapshot', {
      site: deps.site,
      pid,
      outcome,
      reason,
      ...(count !== undefined && { memberCount: count })
    })
  const markLate = () => {
    s.late = s.logPending = true
    s.gone = false
  }

  return {
    readReleaseBound,
    markKillAttempted: (hasTree: boolean) => {
      s.killedNoTree ||= !hasTree
    },
    isRefused: (pid: number | undefined) => refusalFor(pid) !== null,
    isUnobservable: (pid: number | undefined, hasTree: boolean, hasRootExit: boolean) =>
      deps.exited() && (!hasRootExit || (hasTree ? s.late && s.gone : refusalFor(pid) !== null)),
    async snapshotBeforeKill(rootPid: number) {
      const root = rootIdentityFor(rootPid) ?? deps.readRootIdentity(rootPid)
      let late = false
      const captured = root
        ? await deps.snapshotWithBound(root, (rows) => {
            late =
              deps.exited() &&
              !rows.some((r) => r.pid === root.pid && r.creationTimeMs === root.born)
            return late ? readReleaseBound() : undefined
          })
        : null
      s.reused ||= captured?.reason === 'root-pid-reused'
      if (captured?.snapshot && late) {
        markLate()
      }
      return captured?.snapshot ?? null
    },
    async captureLate(rootPid: number, rootExit: Promise<void>) {
      const refused = refusalFor(rootPid)
      const root = rootIdentityFor(rootPid)
      if (refused || !root) {
        logLate(rootPid, 'unverifiable', refused ?? 'root-identity-missing')
        return null
      }
      return (lateCapture ??= waitForProcessExitUntil(rootExit, deps.forcedExitMs)
        .then(async () => {
          const bound = readReleaseBound()
          const captured =
            bound === null
              ? fail('root-exit-bound-missing')
              : killedBeforeSnapshot()
                ? null
                : await deps.snapshotWithBound(root, () => bound)
          if (!captured || killedBeforeSnapshot() || !captured.snapshot) {
            const reason =
              !captured || killedBeforeSnapshot()
                ? 'killed-without-snapshot'
                : (captured.reason ?? 'killed-without-snapshot')
            s.reused ||= reason === 'root-pid-reused'
            logLate(root.pid, 'unverifiable', reason)
            return null
          }
          markLate()
          return captured.snapshot
        })
        .finally(() => {
          lateCapture = null
        }))
    },
    finalizeVerdict(
      rootPid: number,
      raw: DescendantTreeVerdict,
      memberCount: number,
      expansionLost: boolean,
      terminateJob?: () => boolean
    ): DescendantTreeVerdict {
      const exited = raw === 'exited'
      if (exited && !expansionLost) {
        terminateJob?.()
      }
      if (!s.late) {
        return exited && !expansionLost ? 'exited' : exited ? 'unverifiable' : raw
      }
      const verdict: DescendantTreeVerdict = exited ? 'unverifiable' : raw
      s.gone = exited
      if (s.logPending) {
        s.logPending = false
        logLate(
          rootPid,
          verdict,
          exited
            ? 'members-verified-gone'
            : raw === 'live'
              ? 'members-still-live'
              : 'verify-unverifiable',
          memberCount
        )
      }
      return verdict
    }
  }
}
