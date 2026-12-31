import type { OrchestrationDbConnection } from '../orchestration-db'
import type { QuestionRow } from '../orchestration-records'

export type QuestionState = Pick<QuestionRow, 'status' | 'told'>

/** Whether the `remote_dispatches` row `rd` has settled. */
export const REMOTE_DISPATCH_SETTLED_SQL = `(rd.worker_state IN ('succeeded', 'failed', 'stopped', 'abandoned')
        OR (rd.worker_state IS NULL AND rd.status NOT IN ('pending', 'dispatched')))`

/** Every worker `ask` with its state. One from a paired computer's worker has no thread here, so its
 *  settled Dispatch closes it, as closeQuestionsForDispatch does a local one. */
const QUESTION_STATES_SQL = `
  SELECT message_id, status, told FROM question_threads
  UNION ALL
  SELECT q.message_id,
    CASE WHEN q.ended = 'answered' THEN 'answered'
      WHEN ${REMOTE_DISPATCH_SETTLED_SQL} THEN 'closed'
      ELSE 'pending' END AS status,
    NULLIF(q.ended, 'answered') AS told
  FROM remote_owned_questions q LEFT JOIN remote_dispatches rd ON rd.dispatch_id = q.dispatch_id`

export const PENDING_QUESTION_IDS_SQL = `SELECT message_id FROM (${QUESTION_STATES_SQL}) WHERE status = 'pending'`

/** Reads one question's state; undefined for a message that is not a worker's `ask`. */
export function questionStateReader(
  connection: OrchestrationDbConnection
): (messageId: string) => QuestionState | undefined {
  const statement = connection.db.prepare(
    `SELECT status, told FROM (${QUESTION_STATES_SQL}) WHERE message_id = ?`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both branches project QuestionState's columns.
  return (messageId) => statement.get(messageId) as QuestionState | undefined
}
