import type { DescendantSnapshot } from './pty-descendant-termination'
import type { ProcessTableCapture } from './pty-descendant-fresh-table'
import type { ProcessTableRow } from './pty-process-table-parser'

export function snapshotCapturedAtMs(snapshot: DescendantSnapshot, pid: number): number {
  return snapshot.capturedAtMsByPid?.[String(pid)] ?? snapshot.capturedAtMs
}

/** How often each snapshot process was missing from a fresh process table since it was last seen. */
export class DescendantSightings {
  private readonly freshAbsences: Map<number, number>
  // Absence counts only from reads started after the last sighting; older in-flight scans can miss new forks.
  private readonly lastSeenAtMs: Map<number, number>

  constructor(private readonly snapshot: DescendantSnapshot) {
    this.freshAbsences = new Map(snapshot.descendants.map((row) => [row.pid, 0]))
    this.lastSeenAtMs = new Map(
      snapshot.descendants.map((row) => [row.pid, snapshotCapturedAtMs(snapshot, row.pid)])
    )
  }

  /** `matches` are the rows of `capture` proven to be snapshot processes. */
  record(capture: ProcessTableCapture, matches: readonly ProcessTableRow[]): void {
    const observed = new Set(matches.map((current) => current.pid))
    for (const row of this.snapshot.descendants) {
      const lastSeen = this.lastSeenAtMs.get(row.pid) ?? Infinity
      if (observed.has(row.pid)) {
        this.freshAbsences.set(row.pid, 0)
        // A read that started earlier but resolved later must not move the sighting back.
        this.lastSeenAtMs.set(row.pid, Math.max(lastSeen, capture.capturedAtMs))
      } else if (capture.capturedAtMs > lastSeen) {
        this.freshAbsences.set(row.pid, (this.freshAbsences.get(row.pid) ?? 0) + 1)
      }
    }
  }

  /** Whether every snapshot process but `exceptPid` is a zombie or was missing `freshAbsences` times. */
  allExited(
    matches: readonly ProcessTableRow[],
    freshAbsences: number,
    exceptPid?: number
  ): boolean {
    // An identity-matched zombie has exited; its PID and group still need independent reaping.
    const zombies = new Set(matches.filter((row) => row.zombie).map((row) => row.pid))
    return this.snapshot.descendants.every(
      (row) =>
        row.pid === exceptPid ||
        zombies.has(row.pid) ||
        (this.freshAbsences.get(row.pid) ?? 0) >= freshAbsences
    )
  }
}
