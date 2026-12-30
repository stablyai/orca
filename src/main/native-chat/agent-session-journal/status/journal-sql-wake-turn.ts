import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionWakeTurn } from '#shared/agent-session/requests/structured-agent-session-wake-turn'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

/** Reports answer the task, but their prose still counts for the quiet-answer check. */
export function isJournalSqlSkippedWakeTurn(
  { db, prefix }: { db: JournalSqlScope['db']; prefix: readonly [string, string] },
  item: Pick<AgentJournalRenderItem, 'itemId' | 'body'>,
  emptyOnly = false
): boolean {
  const turn = readAgentJournalTurn(item.body)
  if (!isStructuredAgentSessionWakeTurn(item.itemId, turn)) {
    return false
  }
  if (!emptyOnly && turn?.originCallIds?.length) {
    return true
  }
  // Same rule as isStructuredAgentSessionWakeNoticeRow, on the indexed columns.
  return !db
    .prepare(
      `SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
       WHERE session_id=? AND epoch=? AND turn_item_id=? AND hidden=0
         AND NOT (kind='message' AND message_role='system') LIMIT 1`
    )
    .get(...prefix, item.itemId)
}
