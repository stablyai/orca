import type { OrchestrationDb } from '../orchestration-db'
import { hasColumn } from '../schema/schema-column-probes'

/** Work a remote home owns that this host paused because it lost the coordinator's gateway: with no route
 *  to model or forge APIs it could only fail. Released by the host itself once the credential gateway answers.
 *  Kept on disk so a restart never leaves a paused agent nobody resumes. Created with the tables on open.
 *  Written before the stop is sent (pending) and confirmed once the PTY reports it delivered. */
export const GATEWAY_PAUSE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS gateway_pauses (
  dispatch_id  TEXT PRIMARY KEY,
  pty_id       TEXT NOT NULL,
  paused_at    TEXT NOT NULL,
  confirmed    INTEGER NOT NULL DEFAULT 0
);
`

export type GatewayPause = { dispatchId: string; ptyId: string; pausedAt: string }

const withConfirmed = new WeakSet<OrchestrationDb>()

/** Tables from builds before pending pauses lack the column; every earlier row was sent, so confirmed. */
function ensureConfirmedColumn(db: OrchestrationDb): void {
  if (withConfirmed.has(db)) {
    return
  }
  if (!hasColumn(db.db, 'gateway_pauses', 'confirmed')) {
    db.db.exec('ALTER TABLE gateway_pauses ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1')
  }
  withConfirmed.add(db)
}

/** The stop reached the PTY: the host reports its work paused only for these. */
export function confirmGatewayPause(db: OrchestrationDb, dispatchId: string): void {
  ensureConfirmedColumn(db)
  db.db.prepare('UPDATE gateway_pauses SET confirmed = 1 WHERE dispatch_id = ?').run(dispatchId)
}

export function hasConfirmedGatewayPause(db: OrchestrationDb): boolean {
  ensureConfirmedColumn(db)
  return db.db.prepare('SELECT 1 FROM gateway_pauses WHERE confirmed = 1').get() !== undefined
}

/** Every pause, pending or confirmed: a resume is sent to each. */
export function listGatewayPauses(db: OrchestrationDb): GatewayPause[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the select names exactly these columns.
  const rows = db.db
    .prepare('SELECT dispatch_id, pty_id, paused_at FROM gateway_pauses ORDER BY rowid')
    .all() as { dispatch_id: string; pty_id: string; paused_at: string }[]
  return rows.map((row) => ({
    dispatchId: row.dispatch_id,
    ptyId: row.pty_id,
    pausedAt: row.paused_at
  }))
}

/** One pause per dispatch: a second gateway loss keeps the first PTY it recorded. */
export function addGatewayPause(db: OrchestrationDb, pause: GatewayPause): GatewayPause {
  ensureConfirmedColumn(db)
  db.db
    .prepare(
      'INSERT OR IGNORE INTO gateway_pauses (dispatch_id, pty_id, paused_at) VALUES (?, ?, ?)'
    )
    .run(pause.dispatchId, pause.ptyId, pause.pausedAt)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row was just ensured; the select names its columns.
  const row = db.db
    .prepare('SELECT dispatch_id, pty_id, paused_at FROM gateway_pauses WHERE dispatch_id = ?')
    .get(pause.dispatchId) as { dispatch_id: string; pty_id: string; paused_at: string }
  return { dispatchId: row.dispatch_id, ptyId: row.pty_id, pausedAt: row.paused_at }
}

export function removeGatewayPause(db: OrchestrationDb, dispatchId: string): void {
  db.db.prepare('DELETE FROM gateway_pauses WHERE dispatch_id = ?').run(dispatchId)
}

export function isGatewayPausedPty(db: OrchestrationDb, ptyId: string): boolean {
  return db.db.prepare('SELECT 1 FROM gateway_pauses WHERE pty_id = ?').get(ptyId) !== undefined
}

/** A wake hold on the same PTY still waits for its home: the credential gateway coming back must not resume it. */
export function hasOpenWakeHoldOnPty(db: OrchestrationDb, ptyId: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM wake_holds WHERE pty_id = ? AND (verdict IS NULL OR verdict = 'superseded')`
      )
      .get(ptyId) !== undefined
  )
}
