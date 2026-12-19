import { z } from 'zod'
import type { OrchestrationDb } from '../orchestration-db'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

/** A move asked for while its worker was in a turn: one per Dispatch, a newer ask replaces it.
 *  Kept across restarts; the row goes when the move ran, failed or was cancelled. Once the runner
 *  starts it (`started_at`), neither a cancel nor a newer ask can stop it. */
export const QUEUED_MOVE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS queued_worker_moves (
  dispatch_id      TEXT PRIMARY KEY,
  task_id          TEXT NOT NULL,
  to_host          TEXT NOT NULL,
  to_name          TEXT NOT NULL,
  repo             TEXT,
  requested_by     TEXT NOT NULL,
  warning          TEXT,
  requested_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at       TEXT
);
`

export type QueuedMove = {
  dispatchId: string
  taskId: string
  /** The target as the move takes it: `here`, or a paired server's name or id. */
  to: string
  toName: string
  repo: string | null
  /** Who the move starts as when it runs: the Run's bound coordinator. */
  requestedBy: string
  warning: string | null
  requestedAt: string
  /** When the runner started the move; null while it waits for the turn's end. */
  startedAt: string | null
}

const Row = lazyZodSchema(() =>
  z.object({
    dispatch_id: z.string(),
    task_id: z.string(),
    to_host: z.string(),
    to_name: z.string(),
    repo: z.string().nullable(),
    requested_by: z.string(),
    warning: z.string().nullable(),
    requested_at: z.string(),
    started_at: z.string().nullable()
  })
)

function fromRow(value: unknown): QueuedMove | null {
  const row = Row.safeParse(value)
  if (!row.success) {
    return null
  }
  const r = row.data
  return {
    dispatchId: r.dispatch_id,
    taskId: r.task_id,
    to: r.to_host,
    toName: r.to_name,
    repo: r.repo,
    requestedBy: r.requested_by,
    warning: r.warning,
    requestedAt: r.requested_at,
    startedAt: r.started_at
  }
}

/** Records the move, replacing one already queued for the same Dispatch; null when the one
 *  queued is already running (it is kept). */
export function putQueuedMove(
  db: OrchestrationDb,
  move: Omit<QueuedMove, 'requestedAt' | 'startedAt'>
): QueuedMove | null {
  const result = db.db
    .prepare(
      `INSERT INTO queued_worker_moves
         (dispatch_id, task_id, to_host, to_name, repo, requested_by, warning)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET task_id = excluded.task_id,
         to_host = excluded.to_host, to_name = excluded.to_name, repo = excluded.repo,
         requested_by = excluded.requested_by, warning = excluded.warning,
         requested_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE queued_worker_moves.started_at IS NULL`
    )
    .run(
      move.dispatchId,
      move.taskId,
      move.to,
      move.toName,
      move.repo,
      move.requestedBy,
      move.warning
    )
  if (Number(result.changes) === 0) {
    return null
  }
  const stored = getQueuedMove(db, move.dispatchId)
  if (!stored) {
    throw new Error(`The queued move of ${move.dispatchId} was not stored`)
  }
  return stored
}

export function getQueuedMove(db: OrchestrationDb, dispatchId: string): QueuedMove | null {
  return fromRow(
    db.db.prepare('SELECT * FROM queued_worker_moves WHERE dispatch_id = ?').get(dispatchId)
  )
}

export function hasQueuedMoves(db: OrchestrationDb): boolean {
  return db.db.prepare('SELECT 1 FROM queued_worker_moves LIMIT 1').get() !== undefined
}

export function listQueuedMoves(db: OrchestrationDb): QueuedMove[] {
  return db.db
    .prepare('SELECT * FROM queued_worker_moves ORDER BY requested_at')
    .all()
    .flatMap((value) => fromRow(value) ?? [])
}

/** Drops the move; with `requestedAt`, only that ask (a newer one queued meanwhile stays).
 *  Without it, only a move not yet started: a running one is the runner's to clear. */
export function clearQueuedMove(
  db: OrchestrationDb,
  dispatchId: string,
  requestedAt?: string
): boolean {
  const result =
    requestedAt === undefined
      ? db.db
          .prepare('DELETE FROM queued_worker_moves WHERE dispatch_id = ? AND started_at IS NULL')
          .run(dispatchId)
      : db.db
          .prepare('DELETE FROM queued_worker_moves WHERE dispatch_id = ? AND requested_at = ?')
          .run(dispatchId, requestedAt)
  return Number(result.changes) > 0
}

/** Marks that ask as running; false when it was cancelled or replaced meanwhile. */
export function startQueuedMove(
  db: OrchestrationDb,
  dispatchId: string,
  requestedAt: string
): boolean {
  const result = db.db
    .prepare(
      `UPDATE queued_worker_moves SET started_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE dispatch_id = ? AND requested_at = ? AND started_at IS NULL`
    )
    .run(dispatchId, requestedAt)
  return Number(result.changes) > 0
}

/** Puts a started ask back to waiting: its worker was in a turn after all. */
export function unstartQueuedMove(
  db: OrchestrationDb,
  dispatchId: string,
  requestedAt: string
): void {
  db.db
    .prepare(
      'UPDATE queued_worker_moves SET started_at = NULL WHERE dispatch_id = ? AND requested_at = ?'
    )
    .run(dispatchId, requestedAt)
}

/** A runner starting fresh has nothing under way: a mark left by one that died is stale. */
export function unstartAllQueuedMoves(db: OrchestrationDb): void {
  db.db
    .prepare('UPDATE queued_worker_moves SET started_at = NULL WHERE started_at IS NOT NULL')
    .run()
}
