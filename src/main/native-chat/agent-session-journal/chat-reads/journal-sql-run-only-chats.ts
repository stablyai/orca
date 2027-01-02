import type Database from '../../../sqlite/sync-database'
import { JOURNAL_ASYNC_QUESTION_ROWS } from '../database/journal-async-question-index'
import {
  hasJournalEndedTurnCounts,
  JOURNAL_ENDED_TURN_COUNTS
} from '../database/journal-ended-turn-counts'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import { readJournalDomainEndedTurnCount } from './journal-domain-send-and-prompt-reads'
import { JournalSqlScope } from './journal-sql-scope'

/** `singleTurn`: exactly one of the chat's turns has ended, so nothing was answered after the run's. */
export type JournalRunOnlyChat = { runId: string; singleTurn: boolean }

const senderOf = (json: string, body: string): string =>
  ['automationRun.runId', 'from.kind']
    .map(
      (field) => `CASE WHEN json_valid(${json}) THEN json_extract(${json},'${body}.${field}') END`
    )
    .join(',')

/** The chats only one automation run wrote in, whose agent asked nothing and whose queue is empty,
 *  each with that run. Another agent's message counts only while it waits in the queue; one that
 *  doesn't say whose it is is a person's. */
export function readJournalSqlRunOnlyChats(
  db: Database.Database,
  sessionIds: readonly string[]
): [sessionId: string, chat: JournalRunOnlyChat][] {
  if (sessionIds.length === 0) {
    return []
  }
  // Pin the additive partial index so stale sqlite_stat1 entries never fall back to scanning every assistant row.
  const asyncQuestionIndex = hasJournalLookupIndex(db, 'journal_items_async_question')
    ? 'INDEXED BY journal_items_async_question'
    : ''
  const hasEndedCounts = hasJournalEndedTurnCounts(db)
  const endedSelect = hasEndedCounts ? ', ended.count AS ended_turns' : ''
  const endedJoin = hasEndedCounts
    ? `LEFT JOIN ${JOURNAL_ENDED_TURN_COUNTS} ended ON ended.session_id=chat.value AND ended.epoch=head.epoch`
    : ''
  return db
    .prepare(`SELECT chat.value AS id, head.epoch AS epoch${endedSelect}, (WITH sent(run, sender) AS (
      SELECT ${senderOf('admission_body_json', '$')}
        FROM journal_submission_attempts WHERE session_id=chat.value
      UNION ALL SELECT ${senderOf('payload_json', '$.body')}
        FROM journal_queue_cards WHERE session_id=chat.value
      UNION ALL SELECT ${senderOf('payload_json', '$.body')}
        FROM journal_items INDEXED BY journal_items_user_message
        WHERE session_id=chat.value AND epoch=head.epoch
          AND hidden=0 AND kind='message' AND message_role='user' AND root=1
    )
    SELECT MIN(run) FROM sent WHERE sender IS NOT 'agent'
    HAVING COUNT(*)=COUNT(run) AND COUNT(DISTINCT run)=1) AS run
    FROM json_each(?) chat LEFT JOIN journal_chat_state head ON head.session_id=chat.value
    ${endedJoin}
    WHERE NOT EXISTS (SELECT 1 FROM journal_queue_cards INDEXED BY journal_queue_order
        WHERE session_id=chat.value AND epoch=head.epoch AND state IN ('waiting','returned'))
      AND NOT EXISTS (SELECT 1 FROM journal_items ${asyncQuestionIndex}
        WHERE session_id=chat.value AND hidden=0 AND ${JOURNAL_ASYNC_QUESTION_ROWS})`)
    .all(JSON.stringify(sessionIds))
    .flatMap(({ id, epoch, ended_turns, run }): [string, JournalRunOnlyChat][] => {
      if (typeof run !== 'string') {
        return []
      }
      const sessionId = String(id)
      const singleTurn =
        typeof epoch === 'string' &&
        (hasEndedCounts
          ? Number(ended_turns ?? 0) === 1
          : readJournalDomainEndedTurnCount(new JournalSqlScope(db, sessionId, epoch)) === 1)
      return [[sessionId, { runId: run, singleTurn }]]
    })
}
