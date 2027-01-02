import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'

/** Work a remote home owns that this host would resume after its own restart: held, not started,
 *  until the home answers. verdict: null until then. On disk: a hold outlives another restart, and so
 *  does an answer the resumer has not settled yet. */
export const RESTART_HOLD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS restart_holds (
  dispatch_id  TEXT PRIMARY KEY,
  hold_id      TEXT NOT NULL UNIQUE,
  held_at      TEXT NOT NULL,
  verdict      TEXT CHECK(verdict IN ('go', 'superseded'))
);
`

export type RestartHoldVerdict = 'go' | 'superseded'

export type RestartHold = {
  dispatchId: string
  holdId: string
  heldAt: string
  verdict: RestartHoldVerdict | null
}

type Row = {
  dispatch_id: string
  hold_id: string
  held_at: string
  verdict: string | null
}

const toHold = (row: Row): RestartHold => ({
  dispatchId: row.dispatch_id,
  holdId: row.hold_id,
  heldAt: row.held_at,
  verdict: row.verdict === 'go' || row.verdict === 'superseded' ? row.verdict : null
})

function readRow(db: OrchestrationDb, sql: string, value: string): RestartHold | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const row = db.db.prepare(sql).get(value) as Row | undefined
  return row ? toHold(row) : null
}

export function readRestartHold(db: OrchestrationDb, dispatchId: string): RestartHold | null {
  return readRow(db, 'SELECT * FROM restart_holds WHERE dispatch_id = ?', dispatchId)
}

/** The open hold for this work, or a new one: a resumer may ask again on every startup sweep. */
export function openRestartHold(
  db: OrchestrationDb,
  dispatchId: string,
  heldAt: string
): RestartHold {
  db.db
    .prepare('INSERT OR IGNORE INTO restart_holds (dispatch_id, hold_id, held_at) VALUES (?, ?, ?)')
    .run(dispatchId, randomUUID(), heldAt)
  const hold = readRestartHold(db, dispatchId)
  if (!hold) {
    throw new Error(`restart hold for ${dispatchId} was not recorded`)
  }
  return hold
}

/** Records the home's answer for exactly this hold (bound by its heldAt); false when stale or answered. */
export function recordRestartVerdict(
  db: OrchestrationDb,
  dispatchId: string,
  heldAt: string,
  verdict: RestartHoldVerdict
): boolean {
  const result = db.db
    .prepare(
      `UPDATE restart_holds SET verdict = ?
        WHERE dispatch_id = ? AND held_at = ? AND verdict IS NULL`
    )
    .run(verdict, dispatchId, heldAt)
  return Number(result.changes) > 0
}

/** Answered holds the resumer has not settled yet: each listener picks its own by holdId. */
export function listAnsweredRestartHolds(db: OrchestrationDb): RestartHold[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const rows = db.db
    .prepare('SELECT * FROM restart_holds WHERE verdict IS NOT NULL ORDER BY rowid')
    .all() as Row[]
  return rows.map(toHold)
}

/** Unanswered holds of work in Runs this home coordinates here; nothing for anyone else. */
export function listRestartHoldsForHome(
  db: OrchestrationDb,
  homeFingerprint: string
): RestartHold[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rh.* over this table returns its row shape.
  const rows = db.db
    .prepare(
      `SELECT rh.* FROM restart_holds rh
         INNER JOIN dispatch_contexts dc ON dc.id = rh.dispatch_id
         INNER JOIN peer_runs pr ON pr.run_id = dc.run_id
        WHERE pr.peer_fingerprint = ? AND rh.verdict IS NULL
        ORDER BY rh.rowid`
    )
    .all(homeFingerprint) as Row[]
  return rows.map(toHold)
}

export function deleteRestartHold(db: OrchestrationDb, holdId: string): void {
  db.db.prepare('DELETE FROM restart_holds WHERE hold_id = ?').run(holdId)
}
