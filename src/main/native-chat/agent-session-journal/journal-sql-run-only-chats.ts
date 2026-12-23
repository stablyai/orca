import type Database from '../../sqlite/sync-database'
import { JOURNAL_ASYNC_QUESTION_ROWS } from './database/journal-async-question-index'

const senderOf = (json: string, body: string): string =>
  ['automationRun.runId', 'from.kind']
    .map(
      (field) => `CASE WHEN json_valid(${json}) THEN json_extract(${json},'${body}.${field}') END`
    )
    .join(',')

/** The chats only one automation run wrote in and whose agent asked nothing, each with that run.
 *  Other agents' messages don't count; one that doesn't say whose it is is a person's. */
export function readJournalSqlRunOnlyChats(
  db: Database.Database,
  sessionIds: readonly string[]
): [string, string][] {
  const read = db.prepare(`WITH sent(run, sender) AS (
      SELECT ${senderOf('admission_body_json', '$')}
        FROM journal_submission_attempts WHERE session_id=?1
      UNION ALL SELECT ${senderOf('payload_json', '$.body')}
        FROM journal_queue_cards WHERE session_id=?1
      UNION ALL SELECT ${senderOf('payload_json', '$.body')}
        FROM journal_items INDEXED BY journal_items_user_message
        WHERE session_id=?1 AND epoch=(SELECT epoch FROM journal_chat_state WHERE session_id=?1)
          AND hidden=0 AND kind='message' AND message_role='user' AND root=1
    )
    SELECT MIN(run) AS run FROM sent WHERE sender IS NOT 'agent' AND NOT EXISTS (
      SELECT 1 FROM journal_items WHERE session_id=?1 AND hidden=0 AND ${JOURNAL_ASYNC_QUESTION_ROWS})
    HAVING COUNT(*)=COUNT(run) AND COUNT(DISTINCT run)=1`)
  return sessionIds.flatMap((id): [string, string][] => {
    const row = read.get(id)
    return typeof row?.run === 'string' ? [[id, row.run]] : []
  })
}
