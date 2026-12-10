import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionWakeTurn } from '../../../shared/agent-session/requests/structured-agent-session-wake-turn'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalStatusItem } from './journal-status-items'

/** A wake turn holding only its task's notices did no agent work, so the turn before it stays latest. */
export function isJournalSqlNoWorkWakeTurn(
  state: JournalSqlStatusContext,
  item: Pick<JournalStatusItem['item'], 'itemId' | 'body'>
): boolean {
  if (!isStructuredAgentSessionWakeTurn(item.itemId, readAgentJournalTurn(item.body))) {
    return false
  }
  // Same rule as isStructuredAgentSessionWakeNoticeRow, on the indexed columns.
  const work = state.scope.db
    .prepare(
      `SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
       WHERE session_id=? AND epoch=? AND turn_item_id=? AND hidden=0
         AND NOT (kind='message' AND message_role='system') LIMIT 1`
    )
    .get(...state.scope.prefix, item.itemId)
  if (!work) {
    return true
  }
  state.scope.examined(work)
  return false
}
