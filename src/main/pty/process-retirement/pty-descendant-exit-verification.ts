import {
  DESCENDANT_KILL_GRACE_MS,
  collectDescendantRows,
  hasUnambiguousStartIdentity,
  readProcessTable,
  readProcessTableBeforeDeadline,
  sendDescendantSignal,
  type DescendantSnapshot,
  type TerminateDeps
} from './pty-descendant-termination'
import {
  DESCENDANT_SNAPSHOT_TIMEOUT_MS,
  type ProcessTableCapture
} from './pty-descendant-fresh-table'
import { DescendantSightings, snapshotCapturedAtMs } from './pty-descendant-sightings'
import type { ProcessTableRow } from './pty-process-table-parser'

export const DESCENDANT_KILL_VERIFY_MS = 3_500

function waitForDelay(ms: number, keepAlive = false): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (!keepAlive) {
      timer.unref?.()
    }
  })
}

function matchingSnapshotRows(
  snapshot: DescendantSnapshot,
  table: readonly ProcessTableRow[],
  rejectDuplicatePids = false
): ProcessTableRow[] {
  const expected = new Map(snapshot.descendants.map((row) => [row.pid, row]))
  const rowsByPid = new Map<number, ProcessTableRow[]>()
  for (const live of table) {
    if (!expected.has(live.pid)) {
      continue
    }
    const rows = rowsByPid.get(live.pid)
    if (rows) {
      rows.push(live)
    } else {
      rowsByPid.set(live.pid, [live])
    }
  }
  return [...expected.entries()].flatMap(([pid, row]) => {
    const rows = rowsByPid.get(pid)
    if (rejectDuplicatePids && rows?.length !== 1) {
      // Non-atomic reads can contain duplicate PIDs; neither row proves identity.
      return []
    }
    return (rows ?? []).filter((live) => live.startedAt === row.startedAt && live.pgid === row.pgid)
  })
}

function rederiveSnapshotPids(
  snapshot: DescendantSnapshot,
  capture: ProcessTableCapture
): ReadonlySet<number> | undefined {
  if (!snapshot.root) {
    return
  }
  const uniqueRows = new Map<number, ProcessTableRow | null>()
  for (const row of capture.rows) {
    uniqueRows.set(row.pid, uniqueRows.has(row.pid) ? null : row)
  }
  const fresh = collectDescendantRows(
    snapshot.root.pid,
    [...uniqueRows.values()].filter((row): row is ProcessTableRow => row !== null),
    capture.capturedAtMs
  )
  if (fresh.root?.startedAt === snapshot.root.startedAt && fresh.rootPgid === snapshot.rootPgid) {
    return fresh.reDerivedPids
  }
  return undefined
}

function hasDuplicateSnapshotPids(
  snapshot: DescendantSnapshot,
  table: readonly ProcessTableRow[]
): boolean {
  const expected = new Set(snapshot.descendants.map((row) => row.pid))
  const counts = new Map<number, number>()
  for (const live of table) {
    if (expected.has(live.pid)) {
      counts.set(live.pid, (counts.get(live.pid) ?? 0) + 1)
    }
  }
  return [...counts.values()].some((count) => count > 1)
}

type VerificationDeps = TerminateDeps & {
  verifyMs?: number
  /** A departing daemon must finish escalation after its last PTY exits. */
  keepAlive?: boolean
  /** Revalidate identities before signaling; used by Claude's close proof. */
  requireIdentityBeforeSignal?: boolean
  /** An interactive shell ignores SIGTERM, so once nothing else from the snapshot lives it gets the SIGHUP a closing
   * terminal sends. Needs requireIdentityBeforeSignal, which records the fresh absences that wait relies on. */
  shellPid?: number
}

/** live requires an identity match; unverifiable means the available observations cannot prove exit or liveness. */
export type DescendantTreeVerdict = 'exited' | 'live' | 'unverifiable'

/** Which of the `pending` rows still are the snapshot's processes beyond doubt. */
function killPermission(
  snapshot: DescendantSnapshot,
  capture: ProcessTableCapture,
  pending: readonly ProcessTableRow[],
  requireIdentity: boolean | undefined
): (row: ProcessTableRow) => boolean {
  const hasOwnIdentity = (row: ProcessTableRow): boolean =>
    hasUnambiguousStartIdentity(row, snapshotCapturedAtMs(snapshot, row.pid))
  const wasReDerived = (row: ProcessTableRow): boolean =>
    requireIdentity === true && snapshot.reDerivedPids?.has(row.pid) === true
  // Birth-second identity needs ownership from this read, not a stale walk.
  const freshPids =
    requireIdentity && pending.some((row) => wasReDerived(row) && !hasOwnIdentity(row))
      ? rederiveSnapshotPids(snapshot, capture)
      : undefined
  return (row) => (wasReDerived(row) && freshPids?.has(row.pid) === true) || hasOwnIdentity(row)
}

function verdictAfterDeadline(
  snapshot: DescendantSnapshot,
  capture: ProcessTableCapture | null | undefined,
  sightings: DescendantSightings,
  requireIdentity: boolean | undefined
): DescendantTreeVerdict {
  if (!capture || (requireIdentity && hasDuplicateSnapshotPids(snapshot, capture.rows))) {
    return 'unverifiable'
  }
  const matches = matchingSnapshotRows(snapshot, capture.rows, requireIdentity)
  if (matches.some((row) => !row.zombie)) {
    return 'live'
  }
  if (!requireIdentity) {
    return 'exited'
  }
  sightings.record(capture, matches)
  return sightings.allExited(matches, 2) ? 'exited' : 'unverifiable'
}

/** An unreadable process table is never proof that a stopped descendant exited. */
export async function terminateDescendantSnapshotAndWait(
  snapshot: DescendantSnapshot,
  deps: VerificationDeps = {}
): Promise<boolean> {
  return (await terminateDescendantSnapshotWithVerdict(snapshot, deps)) === 'exited'
}

export async function terminateDescendantSnapshotWithVerdict(
  snapshot: DescendantSnapshot,
  deps: VerificationDeps = {}
): Promise<DescendantTreeVerdict> {
  const sendSignal = deps.sendSignal ?? sendDescendantSignal
  const readTable = deps.readTable ?? readProcessTable
  const graceMs = deps.graceMs ?? DESCENDANT_KILL_GRACE_MS
  const verifyMs = deps.verifyMs ?? DESCENDANT_KILL_VERIFY_MS
  const deadline = Date.now() + verifyMs
  const forced = new Set<number>()
  const signalled = new Set<number>()
  let shellHungUp = false
  const sightings = new DescendantSightings(snapshot)
  if (!deps.requireIdentityBeforeSignal) {
    for (const row of snapshot.descendants) {
      sendSignal(row.pid, 'SIGTERM')
      signalled.add(row.pid)
    }
  }
  while (Date.now() < deadline) {
    const capture = await readProcessTableBeforeDeadline(
      readTable,
      deps.timeoutMs ?? DESCENDANT_SNAPSHOT_TIMEOUT_MS
    )
    // Retry slow reads within the verification window; a missed deadline supplies no evidence.
    if (capture) {
      if (deps.requireIdentityBeforeSignal && hasDuplicateSnapshotPids(snapshot, capture.rows)) {
        // Duplicate target PIDs prove neither ownership nor exit; do not signal either row.
        await waitForDelay(50, deps.keepAlive)
        continue
      }
      const matches = matchingSnapshotRows(snapshot, capture.rows, deps.requireIdentityBeforeSignal)
      const live = matches.filter((row) => !row.zombie)
      if (deps.requireIdentityBeforeSignal) {
        sightings.record(capture, matches)
      }
      if (live.length === 0) {
        // Require two fresh absences per identity before declaring exit without signalling stale PIDs.
        if (deps.requireIdentityBeforeSignal && !sightings.allExited(matches, 2)) {
          await waitForDelay(50, deps.keepAlive)
          continue
        }
        return 'exited'
      }
      for (const row of live) {
        if (!signalled.has(row.pid)) {
          sendSignal(row.pid, 'SIGTERM')
          signalled.add(row.pid)
        }
      }
      // The shell forwards SIGHUP to its jobs, so wait until a fresh read shows the rest gone; they keep their grace.
      // One absence suffices: only macOS login(1) shells get a shellPid, and macOS ps reads one sysctl snapshot.
      if (
        !shellHungUp &&
        live.length === 1 &&
        live[0].pid === deps.shellPid &&
        sightings.allExited(matches, 1, deps.shellPid)
      ) {
        sendSignal(live[0].pid, 'SIGHUP')
        shellHungUp = true
      }
      if (Date.now() >= deadline - verifyMs + graceMs) {
        const pending = live.filter((row) => !forced.has(row.pid))
        const mayKill = killPermission(snapshot, capture, pending, deps.requireIdentityBeforeSignal)
        for (const row of pending) {
          if (mayKill(row)) {
            sendSignal(row.pid, 'SIGKILL')
            forced.add(row.pid)
          }
        }
      }
    }
    await waitForDelay(50, deps.keepAlive)
  }
  const finalCapture = await readProcessTableBeforeDeadline(
    readTable,
    deps.timeoutMs ?? DESCENDANT_SNAPSHOT_TIMEOUT_MS
  )
  return verdictAfterDeadline(snapshot, finalCapture, sightings, deps.requireIdentityBeforeSignal)
}
