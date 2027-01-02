import type { OrchestrationDb } from '../orchestration-db'
import { RESTART_HOLD_SCHEMA_SQL } from './restart-hold-store'

/** Work a remote home owns that this host froze after it woke. verdict: null until the home answers;
 *  'go' while its resume is delivered; 'superseded' until the work settles (never released before its
 *  stop is confirmed). Kept on disk: an Orca restart must not leave a frozen agent with nobody to release
 *  it. Created with the tables on open, so no version step is needed. */
export const WAKE_HOLD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS wake_holds (
  dispatch_id      TEXT PRIMARY KEY,
  terminal_handle  TEXT NOT NULL,
  pty_id           TEXT NOT NULL,
  woke_at          TEXT NOT NULL,
  last_generation  INTEGER,
  verdict          TEXT CHECK(verdict IN ('go', 'superseded')),
  resume_sends     INTEGER NOT NULL DEFAULT 0
);
${RESTART_HOLD_SCHEMA_SQL}`

export type WakeHoldVerdict = 'go' | 'superseded'

export type WakeHold = {
  dispatchId: string
  terminalHandle: string
  /** The exact PTY frozen: every later signal or kill targets it, never whatever the handle shows now. */
  ptyId: string
  wokeAt: string
  lastGeneration: number | null
  verdict: WakeHoldVerdict | null
  resumeSends: number
}

type WakeHoldRow = {
  dispatch_id: string
  terminal_handle: string
  pty_id: string
  woke_at: string
  last_generation: number | null
  verdict: string | null
  resume_sends: number
}

const toHold = (row: WakeHoldRow): WakeHold => ({
  dispatchId: row.dispatch_id,
  terminalHandle: row.terminal_handle,
  ptyId: row.pty_id,
  wokeAt: row.woke_at,
  lastGeneration: row.last_generation,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK constraint bounds verdict.
  verdict: row.verdict as WakeHoldVerdict | null,
  resumeSends: Number(row.resume_sends)
})

/** Running work of Runs a remote home coordinates here, with the terminal its agent runs in. */
export function listFreezableDispatches(
  db: OrchestrationDb
): { dispatchId: string; terminalHandle: string }[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the select names exactly these two columns.
  const rows = db.db
    .prepare(
      `SELECT dc.id AS dispatch_id, dc.assignee_handle AS terminal_handle
         FROM dispatch_contexts dc
         INNER JOIN peer_runs pr ON pr.run_id = dc.run_id AND pr.state = 'open'
        WHERE dc.status IN ('pending', 'dispatched') AND dc.assignee_handle IS NOT NULL`
    )
    .all() as { dispatch_id: string; terminal_handle: string }[]
  return rows.map((row) => ({ dispatchId: row.dispatch_id, terminalHandle: row.terminal_handle }))
}

export function listWakeHolds(db: OrchestrationDb): WakeHold[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const rows = db.db.prepare('SELECT * FROM wake_holds ORDER BY rowid').all() as WakeHoldRow[]
  return rows.map(toHold)
}

export function readWakeHold(db: OrchestrationDb, dispatchId: string): WakeHold | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const row = db.db.prepare('SELECT * FROM wake_holds WHERE dispatch_id = ?').get(dispatchId) as
    | WakeHoldRow
    | undefined
  return row ? toHold(row) : null
}

/** A new wake turns a hold being released (go) into a fresh one; an unanswered or superseded one stays. */
export function addWakeHold(
  db: OrchestrationDb,
  hold: Pick<WakeHold, 'dispatchId' | 'terminalHandle' | 'ptyId' | 'wokeAt'>
): void {
  db.db
    .prepare(
      `INSERT INTO wake_holds (dispatch_id, terminal_handle, pty_id, woke_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         pty_id = excluded.pty_id, woke_at = excluded.woke_at, verdict = NULL, resume_sends = 0
       WHERE wake_holds.verdict = 'go'`
    )
    .run(hold.dispatchId, hold.terminalHandle, hold.ptyId, hold.wokeAt)
}

/** Records the home's verdict for one exact hold; true when it now stands. Superseded never turns go;
 *  a go turns superseded only for a newer generation (the work moved after it was released). */
export function recordWakeVerdict(
  db: OrchestrationDb,
  hold: Pick<WakeHold, 'dispatchId' | 'wokeAt'>,
  verdict: WakeHoldVerdict,
  generation: number
): boolean {
  const result = db.db
    .prepare(
      `UPDATE wake_holds SET verdict = ?1, last_generation = MAX(COALESCE(last_generation, ?2), ?2)
        WHERE dispatch_id = ?3 AND woke_at = ?4 AND (verdict IS NULL OR verdict = ?1
          OR (verdict = 'go' AND ?1 = 'superseded' AND COALESCE(last_generation, -1) < ?2))`
    )
    .run(verdict, generation, hold.dispatchId, hold.wokeAt)
  return result.changes === 1
}

/** Counts one delivered resume of this exact go hold; the hold goes after enough of them. */
export function countWakeResumeSend(
  db: OrchestrationDb,
  hold: Pick<WakeHold, 'dispatchId' | 'wokeAt'>,
  enough: number
): void {
  db.db
    .prepare(
      `UPDATE wake_holds SET resume_sends = resume_sends + 1
        WHERE dispatch_id = ? AND woke_at = ? AND verdict = 'go'`
    )
    .run(hold.dispatchId, hold.wokeAt)
  db.db
    .prepare(
      `DELETE FROM wake_holds
        WHERE dispatch_id = ? AND woke_at = ? AND verdict = 'go' AND resume_sends >= ?`
    )
    .run(hold.dispatchId, hold.wokeAt, enough)
}

export function removeWakeHold(db: OrchestrationDb, dispatchId: string): void {
  db.db.prepare('DELETE FROM wake_holds WHERE dispatch_id = ?').run(dispatchId)
}

/** Unanswered or released holds whose work settled. A superseded one stays until the host has released
 *  its frozen processes itself (settleSuperseded), since settling the Dispatch does not unfreeze them. */
export function pruneSettledWakeHolds(db: OrchestrationDb): void {
  db.db.exec(
    `DELETE FROM wake_holds WHERE (verdict IS NULL OR verdict = 'go') AND dispatch_id NOT IN (
       SELECT id FROM dispatch_contexts WHERE status IN ('pending', 'dispatched'))`
  )
}

export function isWakeHoldWorkActive(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM dispatch_contexts WHERE id = ? AND status IN ('pending', 'dispatched')`
      )
      .get(dispatchId) !== undefined
  )
}

/** Unanswered holds of work in Runs the given home coordinates here: one home never sees another's. */
export function listWakeHoldsForHome(db: OrchestrationDb, homeFingerprint: string): WakeHold[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wh.* over this table returns its row shape.
  const rows = db.db
    .prepare(
      `SELECT wh.* FROM wake_holds wh
         INNER JOIN dispatch_contexts dc ON dc.id = wh.dispatch_id
         INNER JOIN peer_runs pr ON pr.run_id = dc.run_id
        WHERE pr.peer_fingerprint = ? AND wh.verdict IS NULL
        ORDER BY wh.rowid`
    )
    .all(homeFingerprint) as WakeHoldRow[]
  return rows.map(toHold)
}
