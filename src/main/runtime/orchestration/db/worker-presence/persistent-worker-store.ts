import type { OrchestrationDb } from '../orchestration-db'
import { readCoordinatorMailCount } from '../messages/dispatch-read-mail'

export function markPersistentWorker(db: OrchestrationDb, dispatchId: string): void {
  db.db.prepare('INSERT OR IGNORE INTO persistent_workers (dispatch_id) VALUES (?)').run(dispatchId)
}

export function isPersistentWorker(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.db.prepare('SELECT 1 FROM persistent_workers WHERE dispatch_id = ?').get(dispatchId) !==
    undefined
  )
}

/** The worker says the turn it is in ends in an intentional pause. False: it never opted in. */
export function declarePersistentWorkerIdle(
  db: OrchestrationDb,
  dispatchId: string,
  now = Date.now()
): boolean {
  // A count, not the highest sequence: an older message can be read after a newer one.
  const mail = readCoordinatorMailCount(db, dispatchId)
  return (
    Number(
      db.db
        .prepare(
          `UPDATE persistent_workers SET idle_declared_at_ms = ?, idle_after_mail = ?
            WHERE dispatch_id = ?`
        )
        .run(now, mail, dispatchId).changes
    ) > 0
  )
}

/** A declaration is good for one rest: a new turn or a decided rest uses it up. */
export function clearPersistentWorkerIdle(db: OrchestrationDb, dispatchId: string): void {
  db.db
    .prepare(
      `UPDATE persistent_workers SET idle_declared_at_ms = NULL, idle_after_mail = NULL
        WHERE dispatch_id = ? AND idle_declared_at_ms IS NOT NULL`
    )
    .run(dispatchId)
}

/** Whether the pause covers a turn: declared during it, with no coordinator mail taken since.
 *  Holds even when the turn's working edge was never seen to clear an older declaration. */
export function isDeclaredIdleRest(
  db: OrchestrationDb,
  dispatchId: string,
  rest: { turnStartedAt?: number; mailTaken?: number }
): boolean {
  const row = db.db
    .prepare(
      'SELECT idle_declared_at_ms, idle_after_mail FROM persistent_workers WHERE dispatch_id = ?'
    )
    .get(dispatchId)
  // A rest seen without its mail (background work ending) is judged by what has been taken by now.
  const mailTaken = rest.mailTaken ?? readCoordinatorMailCount(db, dispatchId)
  return (
    typeof row?.idle_declared_at_ms === 'number' &&
    (rest.turnStartedAt === undefined || row.idle_declared_at_ms >= rest.turnStartedAt) &&
    mailTaken <= Number(row.idle_after_mail ?? 0)
  )
}

/** SQL: the dispatch `id` names rests in an accepted pause. The declaration is spent by then. */
export function persistentWorkerPausedSql(id: string): string {
  return `EXISTS(SELECT 1 FROM persistent_worker_pauses p
    JOIN worker_presence w ON w.dispatch_id = p.dispatch_id
    WHERE p.dispatch_id = ${id} AND w.presence = 'resting' AND w.generation = p.generation)`
}

/** Whether the worker still rests in the accepted pause `restKey` names. */
export function isAcceptedPauseRest(
  db: OrchestrationDb,
  dispatchId: string,
  restKey: string
): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM persistent_worker_pause_rests r
          WHERE r.dispatch_id = ? AND r.rest_key = ? AND ${persistentWorkerPausedSql('r.dispatch_id')}`
      )
      .get(dispatchId, restKey) !== undefined
  )
}

/** The rest, by presence generation and turn key, that was accepted as a pause. */
export function recordPersistentWorkerPause(
  db: OrchestrationDb,
  dispatchId: string,
  generation: number,
  restKey: string
): void {
  db.db
    .prepare(
      `INSERT INTO persistent_worker_pauses (dispatch_id, generation) VALUES (?, ?)
         ON CONFLICT(dispatch_id) DO UPDATE SET generation = excluded.generation`
    )
    .run(dispatchId, generation)
  db.db
    .prepare(
      `INSERT INTO persistent_worker_pause_rests (dispatch_id, rest_key) VALUES (?, ?)
         ON CONFLICT(dispatch_id) DO UPDATE SET rest_key = excluded.rest_key`
    )
    .run(dispatchId, restKey)
}
