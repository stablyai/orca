import type { OrchestrationDb } from '../orchestration-db'

/** Reopens still-open worker questions from handed-over Runs for the new coordinator. Clearing the
 *  old taker lets stampQuestionTakes attach them to the new Home when it reads the unread asks. */
export function reopenHandedOverWorkerQuestions(
  db: OrchestrationDb,
  runId: string,
  fromTakers: readonly string[]
): string[] {
  if (fromTakers.length === 0) {
    return []
  }
  const ids = db.db
    .prepare(
      `SELECT q.message_id FROM question_threads q
       WHERE q.run_id = ?1 AND q.status = 'pending' AND q.awaiting = 1
         AND q.taken_by IN (SELECT value FROM json_each(?2))
       UNION
       SELECT q.message_id FROM remote_owned_questions q
       WHERE q.run_id = ?1 AND q.ended IS NULL AND q.awaiting = 1
         AND q.taken_by IN (SELECT value FROM json_each(?2))`
    )
    .all(runId, JSON.stringify(fromTakers))
    .flatMap((row) => (typeof row.message_id === 'string' ? [row.message_id] : []))
  if (ids.length === 0) {
    return []
  }
  const bound = JSON.stringify(ids)
  db.db
    .prepare(
      `UPDATE question_threads SET taken_by = NULL, awaiting = NULL
       WHERE message_id IN (SELECT value FROM json_each(?)) AND status = 'pending' AND awaiting = 1`
    )
    .run(bound)
  db.db
    .prepare(
      `UPDATE remote_owned_questions SET taken_by = NULL, awaiting = NULL
       WHERE message_id IN (SELECT value FROM json_each(?)) AND ended IS NULL AND awaiting = 1`
    )
    .run(bound)
  db.db
    .prepare('UPDATE messages SET read = 0 WHERE id IN (SELECT value FROM json_each(?))')
    .run(bound)
  return ids
}
