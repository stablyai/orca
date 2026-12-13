import type { AgentJournalRenderItem, AgentJournalSubmission } from './agent-session-journal-types'
import type { AgentJournalConnectorDelivery } from './agent-journal-bot-message-fields'
import { agentJournalSubmissionKey } from './agent-session-journal-item-key'
import { journalTurnAnsweredMessages } from './journal-turn-answered-messages'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import { isQuietBotResult, stripQuietBotMarker } from '../../bot-quiet-result'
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
  outcome: 'success' | 'failure' | 'cancellation' | 'superseded' | 'interruption'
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

/** Submission message ids (send and queued card) that will not run a later turn. */
export function nonLiveSubmissionMessageIds(
  submissions: readonly AgentJournalSubmission[]
): Set<string> {
  const ids = new Set<string>()
  for (const sub of submissions) {
    if (
      sub.dispatchState === 'rejected' ||
      sub.notAnswered !== undefined ||
      (sub.dispatchState === 'unknown' && sub.recovered === true)
    ) {
      ids.add(sub.clientMessageId)
      if (sub.queuedMessageId) {
        ids.add(sub.queuedMessageId)
      }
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
        sub?.dispatchState !== 'rejected' &&
        sub?.notAnswered === undefined &&
        !(sub?.dispatchState === 'unknown' && sub.recovered === true) &&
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
