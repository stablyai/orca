import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'

/** The Run's coordinator changed: whoever took its still-awaiting asks decides them again, since a
 *  hold by the coordinator it had ends with that coordinator. */
export function noteRunQuestionTakers(db: OrchestrationDb, runId: string): boolean {
  let notified = false
  for (const { taken_by, message_id } of db.db
    .prepare(
      `SELECT q.taken_by, q.message_id FROM question_threads q JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ?1 AND m.to_handle = ?2 AND q.awaiting = 1
       UNION ALL
       SELECT q.taken_by, q.message_id FROM remote_owned_questions q JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ?1 AND m.to_handle = ?2 AND q.awaiting = 1`
    )
    .all(runId, `run:${runId}`)) {
    if (typeof taken_by === 'string' && typeof message_id === 'string') {
      noteQuestionEdge({ kind: 'coordinator', taker: taken_by, messageId: message_id })
      notified = true
    }
  }
  return notified
}
