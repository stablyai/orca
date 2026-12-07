import {
  DESCENDANT_KILL_VERIFY_MS,
  createDescendantIdentityTracker,
  hasDuplicateSnapshotPids,
  matchingSnapshotRows,
  waitForDelay
} from './pty-descendant-exit-verification'
import { DESCENDANT_SNAPSHOT_TIMEOUT_MS } from './pty-descendant-fresh-table'
import {
  readProcessTable,
  readProcessTableBeforeDeadline,
  type DescendantSnapshot,
  type ProcessTableReader
} from './pty-descendant-termination'
import type { DescendantTreeVerdict } from './pty-descendant-exit-verification'

/** The observation window matches the close-path verification window. */
const DESCENDANT_OBSERVE_VERIFY_MS = DESCENDANT_KILL_VERIFY_MS

export type VerifyDescendantSnapshotReadonlyDeps = {
  readTable?: ProcessTableReader
  timeoutMs?: number
  verifyMs?: number
  keepAlive?: boolean
}

/**
 * Read-only observational re-verification of a retained descendant snapshot against a fresh
 * process table. This is the signal-free counterpart of terminateDescendantSnapshotWithVerdict:
 * it shares the same identity tracking (startedAt + pgid), the same two-fresh-absence exit rule,
 * and the same fail-closed rules (duplicate PIDs, unreadable or stale reads prove nothing), but
 * it never sends a signal — a still-alive descendant is reported as 'live' and preserved, never
 * terminated. A missing or invalidated snapshot proves nothing ('unverifiable'); a retained
 * snapshot that already showed an empty tree proves the tree exited (nothing can reparent into
 * it — the walk was taken while the root still held its children).
 */
export async function verifyDescendantSnapshotReadonly(
  snapshot: DescendantSnapshot | null | undefined,
  deps: VerifyDescendantSnapshotReadonlyDeps = {}
): Promise<DescendantTreeVerdict> {
  if (!snapshot) {
    return 'unverifiable'
  }
  if (snapshot.descendants.length === 0) {
    return 'exited'
  }
  const readTable = deps.readTable ?? readProcessTable
  const verifyMs = deps.verifyMs ?? DESCENDANT_OBSERVE_VERIFY_MS
  const deadline = Date.now() + verifyMs
  const tracker = createDescendantIdentityTracker(snapshot)
  while (Date.now() < deadline) {
    const capture = await readProcessTableBeforeDeadline(
      readTable,
      deps.timeoutMs ?? DESCENDANT_SNAPSHOT_TIMEOUT_MS
    )
    // Retry slow reads within the observation window; a missed deadline supplies no evidence.
    if (capture) {
      if (hasDuplicateSnapshotPids(snapshot, capture.rows)) {
        // Duplicate target PIDs prove neither identity nor exit; keep observing.
        await waitForDelay(50, deps.keepAlive)
        continue
      }
      const matches = matchingSnapshotRows(snapshot, capture.rows, true)
      const live = matches.filter((row) => !row.zombie)
      if (live.length > 0) {
        // Identity-matched and still running: that is positive liveness evidence. Preserve it.
        return 'live'
      }
      tracker.record(capture, matches)
      if (tracker.provenExited(matches)) {
        return 'exited'
      }
    }
    await waitForDelay(50, deps.keepAlive)
  }
  const finalCapture = await readProcessTableBeforeDeadline(
    readTable,
    deps.timeoutMs ?? DESCENDANT_SNAPSHOT_TIMEOUT_MS
  )
  if (!finalCapture || hasDuplicateSnapshotPids(snapshot, finalCapture.rows)) {
    return 'unverifiable'
  }
  const finalMatches = matchingSnapshotRows(snapshot, finalCapture.rows, true)
  if (finalMatches.some((row) => !row.zombie)) {
    return 'live'
  }
  tracker.record(finalCapture, finalMatches)
  return tracker.provenExited(finalMatches) ? 'exited' : 'unverifiable'
}
