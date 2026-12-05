// A send the pause refused before it reached the agent, admitted while a root turn ran (it joined
// that turn): it never ran, so it is no request of the chat's. The turn it joined stays the latest
// request, whether that turn ends before or after the refusal or recovery closes it with no end
// time, so the turn's own end is the one announced and its cut is still continued.
import type Database from '../../sqlite/sync-database'
import { OPENER_TURN_ROW_SQL } from './database/journal-submission-window-indexes'
import { hasJournalLookupIndex } from './journal-sql-index-presence'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlStatusContext } from './journal-sql-status-context'

export function journalSqlPausedWithinTurn(
  state: Pick<JournalSqlStatusContext, 'joinedTurnForItem'>,
  itemId: string,
  send: AgentJournalSubmission | undefined
): boolean {
  return (
    send?.dispatchState === 'rejected' &&
    send.rejection?.kind === 'selectionUnavailableAfterSignInChange' &&
    state.joinedTurnForItem(itemId) !== undefined
  )
}

/** At admission: the root turn running now, which the send joins. One read of the newest root turn. */
export function journalSqlRunningRootTurn(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): string | undefined {
  const index = hasJournalLookupIndex(db, 'journal_items_root_turn_position')
    ? 'journal_items_root_turn_position'
    : 'journal_items_status_turn'
  const row = db
    .prepare(`SELECT item_id,lifecycle_state FROM journal_items INDEXED BY ${index}
    WHERE session_id=? AND epoch=? AND ${OPENER_TURN_ROW_SQL}
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(target.sessionId, target.epoch)
  return row?.lifecycle_state === 'running' ? String(row.item_id) : undefined
}
