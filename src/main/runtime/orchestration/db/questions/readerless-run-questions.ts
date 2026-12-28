import type { OrchestrationDb } from '../orchestration-db'
import type { RunRow } from '../orchestration-records'
import { stampQuestionTakes } from '../messages/mail-taker'
import { noteRunQuestionTakers } from './run-question-takers'
import { runCoordinatorKey } from '../../addressing/orchestration-caller-identity'

/** A Run no one reads mail for: no coordinator, or one of the chats `retiredChats` names. */
function readerless(run: RunRow, retiredChats: readonly string[]): boolean {
  const key = runCoordinatorKey(run)
  if (key.terminalHandle === null && key.paneKey === null) {
    return key.orcaSessionId === null || retiredChats.includes(key.orcaSessionId)
  }
  return false
}

/** Worker asks in a Run no one reads are dropped as a take, left unread so a later coordinator can
 *  still answer them; the question reconciler tells their workers. */
export function dropReaderlessRunQuestions(
  db: OrchestrationDb,
  runId: string,
  retiredChats: readonly string[] = []
): void {
  const run = db.runs.getRun(runId)
  if (!run) {
    return
  }
  const hasReader = run.shared
    ? db.db
        .prepare(
          `SELECT 1 FROM shared_run_coordinators WHERE run_id = ?
           AND (orca_session_id IS NULL OR orca_session_id NOT IN (SELECT value FROM json_each(?))
             OR terminal_handle IS NOT NULL OR pane_key IS NOT NULL) LIMIT 1`
        )
        .get(runId, JSON.stringify(retiredChats))
    : !readerless(run, retiredChats)
  if (hasReader) {
    return
  }
  noteRunQuestionTakers(db, runId)
  const ids = db.db
    .prepare(
      `SELECT q.message_id FROM question_threads q JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ?1 AND m.to_handle = ?2 AND m.read = 0
         AND q.status = 'pending' AND q.taken_by IS NULL
       UNION SELECT r.message_id FROM remote_owned_questions r JOIN messages m ON m.id = r.message_id
       WHERE r.run_id = ?1 AND m.to_handle = ?2 AND m.read = 0
         AND r.ended IS NULL AND r.taken_by IS NULL`
    )
    .all(runId, `run:${runId}`)
    .flatMap(({ message_id }) => (typeof message_id === 'string' ? [message_id] : []))
  if (ids.length > 0) {
    stampQuestionTakes(db, ids, { kind: 'dropped', why: 'no-reader' })
  }
}
