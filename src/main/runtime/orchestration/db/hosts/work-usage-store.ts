import type { OrchestrationDb } from '../orchestration-db'

/** Observed memory of finished work, so a start with no --ram or --profile is sized by what that
 *  kind of work (agent + profile) really used here: per running Dispatch its peak so far, per kind
 *  the peaks of its last few finished runs. Small and bounded; no raw samples are kept. */
export const WORK_USAGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS work_usage_peaks (
  dispatch_id     TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  peak_ram_mib    INTEGER NOT NULL,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS work_usage_history (
  kind            TEXT PRIMARY KEY,
  -- JSON array of peak RAM (MiB) of the last finished runs, oldest first.
  peaks           TEXT NOT NULL,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`

/** Finished runs kept per kind. */
export const USAGE_RUNS_KEPT = 20
/** Fewer finished runs than this: the profile's default still applies. */
export const USAGE_MIN_RUNS = 3

/** The history key of a kind of work: who runs it and what profile it counts as. */
export function usageKind(agent: string | null, profile: string): string {
  return `${agent ?? 'any'}:${profile}`
}

/** Raises a running Dispatch's peak to what was just seen. */
export function notePeak(
  db: OrchestrationDb,
  dispatchId: string,
  kind: string,
  ramMib: number
): void {
  db.db
    .prepare(
      `INSERT INTO work_usage_peaks (dispatch_id, kind, peak_ram_mib) VALUES (?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         peak_ram_mib = MAX(peak_ram_mib, excluded.peak_ram_mib),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
    .run(dispatchId, kind, Math.round(ramMib))
}

function readPeaks(db: OrchestrationDb, kind: string): number[] {
  const row = db.db.prepare('SELECT peaks FROM work_usage_history WHERE kind = ?').get(kind)
  if (typeof row?.peaks !== 'string') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(row.peaks)
    return Array.isArray(parsed)
      ? parsed.filter((v): v is number => typeof v === 'number' && v > 0)
      : []
  } catch {
    return []
  }
}

/** Moves the peaks of Dispatches no longer running into their kind's history. */
export function foldFinishedPeaks(db: OrchestrationDb, running: ReadonlySet<string>): number {
  const rows = db.db.prepare('SELECT dispatch_id, kind, peak_ram_mib FROM work_usage_peaks').all()
  let folded = 0
  for (const row of rows) {
    if (
      typeof row.dispatch_id !== 'string' ||
      typeof row.kind !== 'string' ||
      typeof row.peak_ram_mib !== 'number' ||
      running.has(row.dispatch_id)
    ) {
      continue
    }
    const peaks = [...readPeaks(db, row.kind), row.peak_ram_mib].slice(-USAGE_RUNS_KEPT)
    db.db
      .prepare(
        `INSERT INTO work_usage_history (kind, peaks) VALUES (?, ?)
         ON CONFLICT(kind) DO UPDATE SET peaks = excluded.peaks,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      )
      .run(row.kind, JSON.stringify(peaks))
    db.db.prepare('DELETE FROM work_usage_peaks WHERE dispatch_id = ?').run(row.dispatch_id)
    folded += 1
  }
  return folded
}

/** The 80th percentile of the kind's recent peaks (nearest rank), or null with too few runs. */
export function observedRamMib(db: OrchestrationDb, kind: string): number | null {
  const peaks = readPeaks(db, kind).sort((a, b) => a - b)
  if (peaks.length < USAGE_MIN_RUNS) {
    return null
  }
  return peaks[Math.ceil(peaks.length * 0.8) - 1] ?? null
}
