import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'

/** The Run's coordinator changed: whoever took its still-awaiting asks decides them again, since a
 *  hold by the coordinator it had ends with that coordinator. */
export function noteRunQuestionTakers(db: OrchestrationDb, runId: string): void {
  for (const { taken_by } of db.db
    .prepare(
      `SELECT DISTINCT q.taken_by FROM question_threads q JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ? AND m.to_handle = ? AND q.awaiting = 1`
    )
    .all(runId, `run:${runId}`)) {
    if (typeof taken_by === 'string') {
      noteQuestionEdge({ kind: 'take', taker: taken_by })
    }
  }
}
