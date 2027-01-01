// How each linked worker last ended, kept on the items' side: orchestration retires a settled Dispatch
// after a day, and the item still shows that worker's outcome and time. Used only for what the live
// record can no longer say.
import type SyncDatabase from '../../sqlite/sync-database'
import { ENDED_STATES, msBeforeRun, type BotItemWorkerRun } from './bot-item-kept-worker'
import { integer, optionalInteger, optionalText, text } from './bot-items-rows'

/** Created on open rather than as a migration step, which would make the file read-only to the previous release. */
export function ensureItemWorkerRunsTable(db: SyncDatabase): void {
  db.exec(`CREATE TABLE IF NOT EXISTS item_worker_runs (
    ref TEXT PRIMARY KEY,
    dispatch_id TEXT NOT NULL,
    state TEXT NOT NULL,
    title TEXT,
    agent TEXT,
    host TEXT,
    host_environment_id TEXT,
    started_at INTEGER NOT NULL,
    settled_at INTEGER,
    earlier_runs_ms INTEGER NOT NULL DEFAULT 0,
    report_subject TEXT,
    reason TEXT
  ) WITHOUT ROWID`)
}

/** A file another release last opened may not have the table yet. */
const hasItemWorkerRunsTable = (db: SyncDatabase): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_worker_runs'")
      .get()
  )

export function readItemWorkerRuns(
  db: SyncDatabase,
  refs: readonly string[]
): Record<string, BotItemWorkerRun> {
  const runs: Record<string, BotItemWorkerRun> = {}
  if (refs.length === 0 || !hasItemWorkerRunsTable(db)) {
    return runs
  }
  for (const row of db
    .prepare('SELECT * FROM item_worker_runs WHERE ref IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(refs))) {
    const state = ENDED_STATES.find((entry) => entry === row.state)
    if (state) {
      const ref = text(row, 'ref')
      runs[ref] = {
        ref,
        dispatchId: text(row, 'dispatch_id'),
        state,
        title: optionalText(row, 'title'),
        agent: optionalText(row, 'agent'),
        host: optionalText(row, 'host'),
        hostEnvironmentId: optionalText(row, 'host_environment_id'),
        startedAt: integer(row, 'started_at'),
        settledAt: optionalInteger(row, 'settled_at'),
        earlierRunsMs: integer(row, 'earlier_runs_ms'),
        reportSubject: optionalText(row, 'report_subject'),
        reason: optionalText(row, 'reason')
      }
    }
  }
  return runs
}

export function writeItemWorkerRuns(db: SyncDatabase, runs: readonly BotItemWorkerRun[]): void {
  const kept = readItemWorkerRuns(
    db,
    runs.map((run) => run.ref)
  )
  const write = db.prepare(`INSERT OR REPLACE INTO item_worker_runs (ref, dispatch_id, state, title,
      agent, host, host_environment_id, started_at, settled_at, earlier_runs_ms, report_subject, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const run of runs) {
    const prior = kept[run.ref]
    // A chain's follow-up may be retired first; its earlier run must not replace that end.
    if (prior && prior.dispatchId !== run.dispatchId && prior.startedAt > run.startedAt) {
      continue
    }
    write.run(
      run.ref,
      run.dispatchId,
      run.state,
      run.title,
      run.agent,
      run.host,
      run.hostEnvironmentId,
      run.startedAt,
      run.settledAt,
      // An earlier run's own record may be retired by now.
      Math.max(run.earlierRunsMs, msBeforeRun(prior, run.dispatchId)),
      run.reportSubject,
      run.reason
    )
  }
}
