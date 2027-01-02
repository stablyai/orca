import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import type { JournalStatusItem } from './status/journal-status-items'

/** Whether a person picked an agent in the message that opened this turn, sent or queued; Orca's
 *  own continues and mail never count. A client send's model is the chat's saved one, not a pick of its own,
 *  and a target that only pins the agent the chat already runs is no pick either. */
export function turnPickedByPerson(
  state: JournalSqlStatusContext,
  turn: JournalStatusItem['item']
): boolean {
  const userItemId = readAgentJournalTurn(turn.body)?.userItemId
  if (!userItemId) {
    return false
  }
  const alias = state.scope.db
    .prepare(`SELECT item_id FROM journal_item_aliases
      WHERE session_id=? AND epoch=? AND provider_item_id=?`)
    .get(...state.scope.prefix, userItemId)
  return inputPickedByPerson(
    state.inputForItem(alias ? String(state.scope.examined(alias).item_id) : userItemId)
  )
}

/** Whether a person picked an agent in this send, typed now or queued and drained by Orca. */
export function inputPickedByPerson(
  input: ReturnType<JournalSqlStatusContext['inputForItem']>
): boolean {
  return (
    (input?.origin === 'client' || input?.personPick === true) &&
    input.targetSelection !== undefined &&
    input.defaultTarget !== true
  )
}
