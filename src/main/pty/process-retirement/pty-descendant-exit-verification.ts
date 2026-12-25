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
import type { ProcessTableRow } from './pty-process-table-parser'

export const DESCENDANT_KILL_VERIFY_MS = 3_500

export function waitForDelay(ms: number, keepAlive = false): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (!keepAlive) {
      timer.unref?.()
    }
  })
}

export function matchingSnapshotRows(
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

export function hasDuplicateSnapshotPids(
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
  const missingObservations = new Map(snapshot.descendants.map((row) => [row.pid, 0]))
  // Absence counts only from reads started after the last sighting; older in-flight scans can miss new forks.
  const lastSeenAtMs = new Map(
    snapshot.descendants.map((row) => [
      row.pid,
      snapshot.capturedAtMsByPid?.[String(row.pid)] ?? snapshot.capturedAtMs
    ])
  )
  const recordIdentityObservation = (
    capture: ProcessTableCapture,
    live: readonly ProcessTableRow[]
  ): void => {
    const observed = new Set(live.map((current) => current.pid))
    for (const row of snapshot.descendants) {
      const lastSeen = lastSeenAtMs.get(row.pid) ?? Infinity
      if (observed.has(row.pid)) {
        missingObservations.set(row.pid, 0)
        // A read that started earlier but resolved later must not move the sighting back.
        lastSeenAtMs.set(row.pid, Math.max(lastSeen, capture.capturedAtMs))
      } else if (capture.capturedAtMs > lastSeen) {
        missingObservations.set(row.pid, (missingObservations.get(row.pid) ?? 0) + 1)
      }
    }
  }
  const exitedExcept = (
    matches: readonly ProcessTableRow[],
    freshAbsences: number,
    exceptPid?: number
  ): boolean => {
    // An identity-matched zombie has exited; its PID and group still need independent reaping.
    const zombies = new Set(matches.filter((row) => row.zombie).map((row) => row.pid))
    return snapshot.descendants.every(
      (row) =>
        row.pid === exceptPid ||
        zombies.has(row.pid) ||
        (missingObservations.get(row.pid) ?? 0) >= freshAbsences
    )
  }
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
        recordIdentityObservation(capture, matches)
      }
      if (live.length === 0) {
        // Require two fresh absences per identity before declaring exit without signalling stale PIDs.
        if (deps.requireIdentityBeforeSignal && !exitedExcept(matches, 2)) {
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
        exitedExcept(matches, 1, deps.shellPid)
      ) {
        sendSignal(live[0].pid, 'SIGHUP')
        shellHungUp = true
      }
      if (Date.now() >= deadline - verifyMs + graceMs) {
        const pending = live.filter((row) => !forced.has(row.pid))
        const freshPids =
          deps.requireIdentityBeforeSignal &&
          pending.some(
            (row) =>
              snapshot.reDerivedPids?.has(row.pid) === true &&
              !hasUnambiguousStartIdentity(
                row,
                snapshot.capturedAtMsByPid?.[String(row.pid)] ?? snapshot.capturedAtMs
              )
          )
            ? rederiveSnapshotPids(snapshot, capture)
            : undefined
        for (const row of pending) {
          // Birth-second identity needs ownership from this read, not a stale walk.
          if (
            (deps.requireIdentityBeforeSignal === true &&
              snapshot.reDerivedPids?.has(row.pid) === true &&
              freshPids?.has(row.pid) === true) ||
            hasUnambiguousStartIdentity(
              row,
              snapshot.capturedAtMsByPid?.[String(row.pid)] ?? snapshot.capturedAtMs
            )
          ) {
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
  if (!finalCapture) {
    return 'unverifiable'
  }
  if (deps.requireIdentityBeforeSignal && hasDuplicateSnapshotPids(snapshot, finalCapture.rows)) {
    return 'unverifiable'
  }
  const finalMatches = matchingSnapshotRows(
    snapshot,
    finalCapture.rows,
    deps.requireIdentityBeforeSignal
  )
  if (finalMatches.some((row) => !row.zombie)) {
    return 'live'
  }
  if (deps.requireIdentityBeforeSignal) {
    recordIdentityObservation(finalCapture, finalMatches)
    return exitedExcept(finalMatches, 2) ? 'exited' : 'unverifiable'
  }
  return 'exited'
}

/**
 * Shared identity tracker over a retained snapshot: two fresh absences after the last sighting
 * prove an identity exited. Used by the signal-free read-only observation ladder in
 * pty-descendant-observation and by the close-path verification above.
 */
export function createDescendantIdentityTracker(snapshot: DescendantSnapshot): {
  record: (capture: ProcessTableCapture, matches: readonly ProcessTableRow[]) => void
  provenExited: (matches: readonly ProcessTableRow[]) => boolean
} {
  const missingObservations = new Map(snapshot.descendants.map((row) => [row.pid, 0]))
  // Absence counts only from reads started after the last sighting; older in-flight scans can miss new forks.
  const lastSeenAtMs = new Map(
    snapshot.descendants.map((row) => [
      row.pid,
      snapshot.capturedAtMsByPid?.[String(row.pid)] ?? snapshot.capturedAtMs
    ])
  )
  return {
    record: (capture, matches): void => {
      const observed = new Set(matches.map((current) => current.pid))
      for (const row of snapshot.descendants) {
        const lastSeen = lastSeenAtMs.get(row.pid) ?? Infinity
        if (observed.has(row.pid)) {
          missingObservations.set(row.pid, 0)
          // A read that started earlier but resolved later must not move the sighting back.
          lastSeenAtMs.set(row.pid, Math.max(lastSeen, capture.capturedAtMs))
        } else if (capture.capturedAtMs > lastSeen) {
          missingObservations.set(row.pid, (missingObservations.get(row.pid) ?? 0) + 1)
        }
      }
    },
    provenExited: (matches): boolean => {
      // An identity-matched zombie has exited; its PID and group still need independent reaping.
      const zombies = new Set(matches.filter((row) => row.zombie).map((row) => row.pid))
      return snapshot.descendants.every(
        (row) => zombies.has(row.pid) || (missingObservations.get(row.pid) ?? 0) >= 2
      )
    }
  }
}
