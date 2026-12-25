import {
  DESCENDANT_KILL_VERIFY_MS,
  createDescendantIdentityTracker,
  hasDuplicateSnapshotPids,
  matchingSnapshotRows,
  waitForDelay
} from './pty-descendant-exit-verification'
import {
  DESCENDANT_SNAPSHOT_TIMEOUT_MS,
  type ProcessTableReader
} from './pty-descendant-fresh-table'
import {
  readProcessTable,
  readProcessTableBeforeDeadline,
  type DescendantSnapshot
} from './pty-descendant-termination'
import type { DescendantTreeVerdict } from './pty-descendant-exit-verification'
import type { ProcessTableRow } from './pty-process-table-parser'

/** The observation window matches the close-path verification window. */
const DESCENDANT_OBSERVE_VERIFY_MS = DESCENDANT_KILL_VERIFY_MS

export type VerifyDescendantSnapshotReadonlyDeps = {
  readTable?: ProcessTableReader
  timeoutMs?: number
  verifyMs?: number
  keepAlive?: boolean
  /** Optional containment proof (e.g. owned process group or job gone) covering post-capture forks. */
  verifyContainmentGone?: () => boolean | Promise<boolean>
}

function hasDuplicateRootPid(
  snapshot: DescendantSnapshot,
  rows: readonly ProcessTableRow[]
): boolean {
  if (!snapshot.root) {
    return false
  }
  const rootPid = snapshot.root.pid
  let seen = false
  for (const row of rows) {
    if (row.pid === rootPid) {
      if (seen) {
        return true
      }
      seen = true
    }
  }
  return false
}

function hasLivePostCaptureChild(
  snapshot: DescendantSnapshot,
  rows: readonly ProcessTableRow[]
): boolean {
  if (snapshot.descendants.length === 0) {
    return rows.some(
      (row) =>
        !row.zombie &&
        row.pid !== snapshot.root?.pid &&
        ((snapshot.root !== undefined && row.ppid === snapshot.root.pid) ||
          (snapshot.rootPgid !== null && row.pgid === snapshot.rootPgid))
    )
  }
  const descendantPids = new Set(snapshot.descendants.map((row) => row.pid))
  return rows.some(
    (row) => !row.zombie && !descendantPids.has(row.pid) && descendantPids.has(row.ppid)
  )
}

async function containmentGone(deps: VerifyDescendantSnapshotReadonlyDeps): Promise<boolean> {
  if (!deps.verifyContainmentGone) {
    return false
  }
  try {
    return (await deps.verifyContainmentGone()) === true
  } catch {
    return false
  }
}

/**
 * Read-only observational re-verification of a retained descendant snapshot against a fresh
 * process table. This is the signal-free counterpart of terminateDescendantSnapshotWithVerdict:
 * it shares the same identity tracking (startedAt + pgid), the same two-fresh-absence exit rule,
 * and the same fail-closed rules (duplicate PIDs, unreadable or stale reads prove nothing), but
 * it never sends a signal — a still-alive descendant is reported as 'live' and preserved, never
 * terminated. Empty snapshots still require a fresh table check for post-capture children or group
 * members. Non-empty snapshots cannot rule out children forked by a descendant before it exited
 * from snapshot absence alone, so exit requires an explicit `verifyContainmentGone` proof.
 */
export async function verifyDescendantSnapshotReadonly(
  snapshot: DescendantSnapshot | null | undefined,
  deps: VerifyDescendantSnapshotReadonlyDeps = {}
): Promise<DescendantTreeVerdict> {
  if (!snapshot) {
    return 'unverifiable'
  }
  const readTable = deps.readTable ?? readProcessTable
  const timeoutMs = deps.timeoutMs ?? DESCENDANT_SNAPSHOT_TIMEOUT_MS
  if (snapshot.descendants.length === 0) {
    if (!snapshot.root) {
      return 'unverifiable'
    }
    const capture = await readProcessTableBeforeDeadline(readTable, timeoutMs)
    if (!capture || hasDuplicateRootPid(snapshot, capture.rows)) {
      return 'unverifiable'
    }
    return hasLivePostCaptureChild(snapshot, capture.rows) ? 'live' : 'exited'
  }
  const verifyMs = deps.verifyMs ?? DESCENDANT_OBSERVE_VERIFY_MS
  const deadline = Date.now() + verifyMs
  const tracker = createDescendantIdentityTracker(snapshot)
  while (Date.now() < deadline) {
    const capture = await readProcessTableBeforeDeadline(readTable, timeoutMs)
    // Retry slow reads within the observation window; a missed deadline supplies no evidence.
    if (capture) {
      if (hasDuplicateSnapshotPids(snapshot, capture.rows)) {
        // Duplicate target PIDs prove neither identity nor exit; keep observing.
        await waitForDelay(50, deps.keepAlive)
        continue
      }
      const matches = matchingSnapshotRows(snapshot, capture.rows, true)
      if (matches.some((row) => !row.zombie) || hasLivePostCaptureChild(snapshot, capture.rows)) {
        // Identity-matched descendant or live child forked by one: positive liveness evidence.
        return 'live'
      }
      tracker.record(capture, matches)
      if (tracker.provenExited(matches)) {
        if (!deps.verifyContainmentGone) {
          return 'unverifiable'
        }
        if (await containmentGone(deps)) {
          return 'exited'
        }
      }
    }
    await waitForDelay(50, deps.keepAlive)
  }
  const finalCapture = await readProcessTableBeforeDeadline(readTable, timeoutMs)
  if (!finalCapture || hasDuplicateSnapshotPids(snapshot, finalCapture.rows)) {
    return 'unverifiable'
  }
  const finalMatches = matchingSnapshotRows(snapshot, finalCapture.rows, true)
  if (
    finalMatches.some((row) => !row.zombie) ||
    hasLivePostCaptureChild(snapshot, finalCapture.rows)
  ) {
    return 'live'
  }
  tracker.record(finalCapture, finalMatches)
  if (!tracker.provenExited(finalMatches)) {
    return 'unverifiable'
  }
  return (await containmentGone(deps)) ? 'exited' : 'unverifiable'
}
