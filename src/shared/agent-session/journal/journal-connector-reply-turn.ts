import type {
  AgentJournalAnsweredTurn,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from './agent-session-journal-types'
import type { AgentJournalConnectorDelivery } from './agent-journal-bot-message-fields'
import { agentJournalSubmissionKey } from './agent-session-journal-item-key'
import { journalTurnAnsweredMessages } from './journal-turn-answered-messages'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import { isQuietBotResult, stripQuietBotMarker } from '../../bot-quiet-result'
import type { AgentTurnOutcome } from '../../agent-status/lifecycle/agent-turn-outcome'
import type { JournalConnectorReplyOutcome } from './journal-connector-reply'

// The turn end's mapping to a reply outbox outcome (design item 125 §3), shared by the live fill and
// the boot scan so both say the same for the same turn.

/** A delivery a turn answered, as its journal proves it. `ownerAsked`: the bot's owner sent the
 *  message that carried it (its asker): an older build's row in their own DM keeps its words. */
export type ConnectorReplyStamp = AgentJournalConnectorDelivery & { ownerAsked?: true }

/** A bot's final words for a request. `silencedWhole` preserves an outbox row admitted under the
 *  older rule, where a marker ending the last message silenced the whole reply. */
export function connectorReplyWords(
  prose: string,
  { bot, silencedWhole }: { bot: boolean; silencedWhole?: boolean }
): string | null {
  if (!bot) {
    return prose
  }
  return silencedWhole || isQuietBotResult(prose) ? null : stripQuietBotMarker(prose)
}

/** The outcome a turn's end gives one request it answered. prose: its own root prose (empty when
 *  it wrote none). A success that wrote nothing is done without an answer, never a failure. A
 *  cancellation made only to take a newer message (`steered`) closes silently, answered together
 *  with the turn that takes the newer message. */
export function connectorReplyTurnOutcome(turn: {
  outcome: AgentTurnOutcome
  steered?: boolean
  prose: string
  bot: boolean
  silencedWhole?: boolean
}): { outcome: JournalConnectorReplyOutcome; prose?: string } {
  switch (turn.outcome) {
    case 'success': {
      if (!turn.prose.trim()) {
        return { outcome: 'no_answer' }
      }
      const words = connectorReplyWords(turn.prose, {
        bot: turn.bot,
        silencedWhole: turn.silencedWhole
      })
      return words === null ? { outcome: 'quiet' } : { outcome: 'answered', prose: words }
    }
    case 'failure':
      return { outcome: 'failed' }
    case 'cancellation':
      return { outcome: turn.steered ? 'unattributed' : 'cancelled' }
    case 'superseded':
    case 'interruption':
    case 'unconfirmed':
      return { outcome: 'interrupted' }
  }
}

/** The deliveries a turn answered, by the provider's own evidence: its opener's stamp (a
 *  continuation's: the cut's deliveries it claimed), and each send the provider proved it steered
 *  into the turn (journalTurnAnsweredMessages). Each joined conversation gets the turn's whole
 *  answer (#850). `turnItemId`: the turn row's journal item key. */
export function connectorReplyTurnStamps(
  journal: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  },
  opener: AgentJournalRenderItem | null | undefined,
  turnItemId: string
): ConnectorReplyStamp[] {
  return connectorReplyStampsOf(opener, journalTurnAnsweredMessages(journal, opener, turnItemId))
}

/** connectorReplyTurnStamps from the turn's already-read journalTurnAnsweredMessages. */
export function connectorReplyStampsOf(
  opener: AgentJournalRenderItem | null | undefined,
  answered: readonly AgentJournalRenderItem[]
): ConnectorReplyStamp[] {
  const stamps: ConnectorReplyStamp[] = []
  const seen = new Map<string, ConnectorReplyStamp>()
  // Copies, never the journal's own objects; the same delivery seen again keeps any owner proof.
  const addStamp = (stamp: ConnectorReplyStamp | undefined) => {
    const key = stamp && `${stamp.account}\0${stamp.deliveryId}`
    const known = key === undefined ? undefined : seen.get(key)
    if (stamp && key !== undefined && !known) {
      const copy = { ...stamp }
      seen.set(key, copy)
      stamps.push(copy)
    } else if (known && stamp?.ownerAsked) {
      known.ownerAsked = true
    }
  }
  // A continuation answers the deliveries of the cut it claimed, ahead of anything steered in.
  if (opener?.body.kind === 'message') {
    opener.body.connectorClaim?.origin.forEach(addStamp)
  }
  for (const item of answered) {
    const body = item.body.kind === 'message' ? item.body : null
    if (body?.connectorDelivery) {
      const ownerAsked = body.asker?.role === 'owner'
      addStamp({ ...body.connectorDelivery, ...(ownerAsked ? { ownerAsked: true as const } : {}) })
    }
  }
  return stamps
}

/** Canonical conversation key independent of object property order. */
export function connectorReplyConversationKey(
  account: string,
  conversation: { source: string; externalId: string }
): string {
  return JSON.stringify([account, conversation.source, conversation.externalId])
}

export function isLaterSubmission(
  candidate: AgentJournalSubmission,
  existing: AgentJournalSubmission
): boolean {
  if (
    candidate.submittedSequence !== undefined &&
    existing.submittedSequence !== undefined &&
    candidate.submittedSequence !== existing.submittedSequence
  ) {
    return candidate.submittedSequence > existing.submittedSequence
  }
  if (candidate.submittedAt !== existing.submittedAt) {
    return candidate.submittedAt > existing.submittedAt
  }
  return true
}

/** Whether a submission is terminal/dead and will not run a later turn. */
export function isNonLiveSubmission(sub: AgentJournalSubmission): boolean {
  return (
    sub.dispatchState === 'rejected' ||
    sub.notAnswered !== undefined ||
    (sub.dispatchState === 'unknown' && sub.recovered === true)
  )
}

/** Whether a queued submission has not yet begun to run (still waiting before handover). */
export function isQueuedSubmissionWaiting(sub: AgentJournalSubmission): boolean {
  return (
    !isNonLiveSubmission(sub) &&
    sub.dispatchState === 'pending' &&
    sub.handoverRecorded === true &&
    sub.handedOverAt === undefined &&
    !sub.answeredInTurn
  )
}

function latestSubmissionByCard(
  submissions: readonly AgentJournalSubmission[]
): Map<string, AgentJournalSubmission> {
  const latest = new Map<string, AgentJournalSubmission>()
  for (const sub of submissions) {
    if (!sub.queuedMessageId) {
      continue
    }
    const prev = latest.get(sub.queuedMessageId)
    if (!prev || isLaterSubmission(sub, prev)) {
      latest.set(sub.queuedMessageId, sub)
    }
  }
  return latest
}

/** Latest submission attempt for a message/card id (by `queuedMessageId` or `clientMessageId`). */
export function latestSubmissionForMessageId(
  submissions: readonly AgentJournalSubmission[],
  messageId: string
): AgentJournalSubmission | undefined {
  let latest: AgentJournalSubmission | undefined
  for (const sub of submissions) {
    if (sub.queuedMessageId !== messageId && sub.clientMessageId !== messageId) {
      continue
    }
    if (!latest || isLaterSubmission(sub, latest)) {
      latest = sub
    }
  }
  return latest
}

/** Submission message ids (send and queued card) whose latest attempt will not run a later turn. */
export function nonLiveSubmissionMessageIds(
  submissions: readonly AgentJournalSubmission[]
): Set<string> {
  const ids = new Set<string>()
  for (const sub of submissions) {
    if (isNonLiveSubmission(sub)) {
      ids.add(sub.clientMessageId)
    }
  }
  for (const [cardId, latest] of latestSubmissionByCard(submissions)) {
    if (isNonLiveSubmission(latest)) {
      ids.add(cardId)
    }
  }
  return ids
}

/** Message/card ids whose latest attempt has already begun to run (handed over, accepted, or
 *  opened a turn), so a stale `queued=1` reply row must not count as a waiting follow-up. */
export function startedSubmissionMessageIds(
  journal: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  },
  openerIds?: ReadonlyMap<string, string>
): Set<string> {
  const ids = new Set<string>()
  const providerToItemId = new Map<string, string>()
  for (const sub of journal.submissions) {
    if (sub.providerItemId) {
      providerToItemId.set(sub.providerItemId, agentJournalSubmissionKey(sub.clientMessageId))
    }
  }
  const openedItemIds = new Set<string>()
  for (const item of journal.items) {
    const userItemId = readAgentJournalTurn(item.body)?.userItemId
    if (userItemId) {
      openedItemIds.add(
        openerIds?.get(userItemId) ?? providerToItemId.get(userItemId) ?? userItemId
      )
    }
  }
  const hasBegun = (sub: AgentJournalSubmission): boolean =>
    !isNonLiveSubmission(sub) &&
    (!isQueuedSubmissionWaiting(sub) ||
      openedItemIds.has(agentJournalSubmissionKey(sub.clientMessageId)))
  for (const sub of journal.submissions) {
    if (hasBegun(sub)) {
      ids.add(sub.clientMessageId)
    }
  }
  for (const [cardId, latest] of latestSubmissionByCard(journal.submissions)) {
    if (hasBegun(latest)) {
      ids.add(cardId)
    }
  }
  return ids
}

/** Conversations whose empty turn is superseded by a live follow-up handed into it (not absorbed
 *  via answeredInTurn) or by a later turn opened for the same conversation. */
export function supersededEmptyConversations(
  journal: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  },
  turnItemId: string,
  openerItemId?: string | null,
  openerIds?: ReadonlyMap<string, string>
): Set<string> {
  const turnRow = journal.items.findLast(
    (item) => item.itemId === turnItemId || readAgentJournalTurn(item.body)?.turnId === turnItemId
  )
  if (!turnRow) {
    return new Set()
  }
  const canonicalTurnId = turnRow.itemId
  const submissionByItemId = new Map<string, AgentJournalSubmission>()
  const providerToItemId = new Map<string, string>()
  for (const sub of journal.submissions) {
    const key = agentJournalSubmissionKey(sub.clientMessageId)
    submissionByItemId.set(key, sub)
    if (sub.providerItemId) {
      providerToItemId.set(sub.providerItemId, key)
    }
  }
  const itemById = new Map<string, AgentJournalRenderItem>()
  for (const item of journal.items) {
    itemById.set(item.itemId, item)
  }
  const resolveOpener = (userItemId: string | undefined): AgentJournalRenderItem | undefined => {
    if (!userItemId) {
      return undefined
    }
    const id = openerIds?.get(userItemId) ?? providerToItemId.get(userItemId) ?? userItemId
    return itemById.get(id)
  }
  const resolvedOpenerId =
    openerItemId ?? resolveOpener(readAgentJournalTurn(turnRow.body)?.userItemId)?.itemId
  const superseded = new Set<string>()
  for (const item of journal.items) {
    if (
      item.itemId !== resolvedOpenerId &&
      item.body.kind === 'message' &&
      item.body.role === 'user' &&
      item.body.connectorDelivery &&
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === canonicalTurnId
    ) {
      const sub = submissionByItemId.get(item.itemId)
      if (
        (!sub || !isNonLiveSubmission(sub)) &&
        sub?.answeredInTurn?.turnItemId !== canonicalTurnId
      ) {
        superseded.add(
          connectorReplyConversationKey(
            item.body.connectorDelivery.account,
            item.body.connectorDelivery.conversation
          )
        )
      }
      continue
    }
    if (item.itemId !== canonicalTurnId && item.sequence > turnRow.sequence) {
      const laterTurn = readAgentJournalTurn(item.body)
      const laterOpener = laterTurn ? resolveOpener(laterTurn.userItemId) : undefined
      if (laterOpener?.body.kind === 'message' && laterOpener.body.connectorDelivery) {
        superseded.add(
          connectorReplyConversationKey(
            laterOpener.body.connectorDelivery.account,
            laterOpener.body.connectorDelivery.conversation
          )
        )
      }
    }
  }
  return superseded
}

/** The turns its rows' sends were steered into: a send the provider took into a turn it already ran
 *  in sits past every ended turn, so a window from the oldest send misses that turn. */
export function steeredTurnIds<Row>(
  rows: readonly Row[],
  answeredInTurnOf: (row: Row) => AgentJournalAnsweredTurn | null | undefined
): Set<string> {
  return new Set(
    rows
      .map(answeredInTurnOf)
      .flatMap((answered) => (answered?.via === 'steer' ? [answered.turnItemId] : []))
  )
}
