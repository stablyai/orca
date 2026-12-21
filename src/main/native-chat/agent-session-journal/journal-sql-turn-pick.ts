import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalSubmissionInput } from './journal-store-contracts'
import type { JournalStatusItem } from './journal-status-items'

/** Whether a person picked an agent in the message that opened this turn; Orca's own continues
 *  and mail never count. A client send's model is the chat's saved one, not a pick of its own,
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
  const input = state.inputForItem(alias ? String(state.scope.examined(alias).item_id) : userItemId)
  return (
    input?.origin === 'client' &&
    input.targetSelection !== undefined &&
    input.defaultTarget !== true
  )
}

/** A client's bare target naming the agent the chat already runs only pins it; nobody picked it. */
export function isDefaultClientTarget(
  input: Pick<JournalSubmissionInput, 'origin' | 'targetSelection'>,
  provider: string | undefined
): boolean {
  const target = input.targetSelection
  return (
    input.origin === 'client' &&
    target !== undefined &&
    target.agent === provider &&
    Object.keys(target.options ?? {}).length === 0 &&
    target.permissionMode === undefined
  )
}

/** The submission a send admits: a target's own options replace the send's, a switch drops the
 *  send's options (they were the old agent's), and a default target is marked as no pick. */
export function targetSubmissionInput<T extends JournalSubmissionInput>(
  input: T,
  provider: string | undefined
): T {
  const target = input.targetSelection
  const switches = target !== undefined && provider !== undefined && target.agent !== provider
  const targetOpts = Object.keys(target?.options ?? {}).length ? target?.options : undefined
  const picked = isDefaultClientTarget(input, provider)
    ? { ...input, defaultTarget: true as const }
    : input
  return targetOpts
    ? { ...picked, options: targetOpts }
    : switches
      ? { ...picked, options: undefined }
      : picked
}
