import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import type { JournalSubmissionInput } from './journal-store-contracts'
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
  const input = state.inputForItem(alias ? String(state.scope.examined(alias).item_id) : userItemId)
  return (
    (input?.origin === 'client' || input?.personPick === true) &&
    input.targetSelection !== undefined &&
    input.defaultTarget !== true
  )
}

/** A person's queued card whose target picks an agent or model, as its immediate send would;
 *  agent mail never counts. */
export function queuedCardPickedByPerson(
  card: {
    body: { from?: { kind: string } }
    targetSelection?: JournalSubmissionInput['targetSelection']
    defaultTarget?: true
  },
  provider: string | undefined
): boolean {
  // Judged against the agent it was queued on; a fallback move since then makes no pin a pick.
  return (
    card.body.from?.kind !== 'agent' &&
    card.targetSelection !== undefined &&
    card.defaultTarget !== true &&
    !isDefaultClientTarget({ origin: 'client', targetSelection: card.targetSelection }, provider)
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

/** The target fields a submission keeps from its input. */
export function submissionPickFields(
  input: Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget' | 'personPick'>
): Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget' | 'personPick'> {
  return {
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
    ...(input.defaultTarget ? { defaultTarget: true } : {}),
    ...(input.personPick ? { personPick: true } : {})
  }
}

/** A client submission's target, marked as no pick when it only pins the agent the chat runs. */
export function clientTargetFields(
  targetSelection: JournalSubmissionInput['targetSelection'],
  provider: string | undefined,
  // The card's own target, before a retry added the chat's options to it.
  picked: JournalSubmissionInput['targetSelection'] = targetSelection,
  // The card's target only pinned the agent the chat ran when it was queued.
  pinnedWhenQueued = false
): Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget'> {
  if (!targetSelection) {
    return {}
  }
  const pins =
    picked !== undefined &&
    (pinnedWhenQueued ||
      isDefaultClientTarget({ origin: 'client', targetSelection: picked }, provider))
  return { targetSelection, ...(pins ? { defaultTarget: true } : {}) }
}
