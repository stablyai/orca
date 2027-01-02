import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalConnectorDelivery } from '#shared/agent-session/journal/agent-journal-bot-message-fields'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnOpener,
  type AgentJournalTurnOpenerRows
} from '#shared/agent-session/journal/agent-session-journal-turn-opener'
import { connectorReplyStampsOf } from '#shared/agent-session/journal/journal-connector-reply-turn'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionJournalReads } from '../native-chat/agent-session-journal/journal-reads'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import { readAutomationRunMessage } from '#shared/automations/automation-run-message'
import { stampedPerson, workspaceOfConversation } from '../bots/access/bot-stamped-askers'
import { isOnePerson, type DispatchAsker } from '#shared/bots/access/bot-acts-for'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'

/** Resolve the completed request's persisted opener, never a newer turn or a joined delivery. */
/** The ended turn's own row: its lifecycle record, or the item the turn id names. */
export function endedChatTurnRow(
  items: readonly AgentJournalRenderItem[],
  turnId: string
): AgentJournalRenderItem | undefined {
  return items.findLast(
    (item) =>
      isRootAgentJournalItem(item) &&
      (readAgentJournalTurn(item.body)?.turnId === turnId || item.itemId === turnId)
  )
}

export function endedChatTurnOpener(
  journal: AgentJournalTurnOpenerRows,
  turnId: string
): AgentJournalRenderItem | null {
  const request = journal.items.findLast(
    (item) =>
      isRootAgentJournalItem(item) &&
      (readAgentJournalTurn(item.body)?.turnId === turnId || item.itemId === turnId)
  )
  if (!request) {
    return null
  }
  const turn = readAgentJournalTurn(request.body)
  if (!turn) {
    return request.body.kind === 'message' && request.body.role === 'user' ? request : null
  }
  return turn.userItemId ? agentJournalTurnOpener(journal, turn.userItemId) : null
}

/** `items` ready to resolve any of their turns' openers; null when their aliases can't be read. */
export async function readEndedChatOpenerRows(
  reads: () => Promise<Pick<AgentSessionJournalReads, 'canonicalItemIds'>>,
  items: readonly AgentJournalRenderItem[]
): Promise<AgentJournalTurnOpenerRows | null> {
  return reads()
    .then((journal) => readJournalTurnOpenerRows(journal, items))
    .catch(() => null)
}

/** The ended turn's opener; undefined (unknown, never another turn's) when its aliases can't be read. */
export async function readEndedChatTurnOpener(
  reads: () => Promise<Pick<AgentSessionJournalReads, 'canonicalItemIds'>>,
  items: readonly AgentJournalRenderItem[],
  turnId: string
): Promise<AgentJournalRenderItem | null | undefined> {
  const rows = await readEndedChatOpenerRows(reads, items)
  return rows ? endedChatTurnOpener(rows, turnId) : undefined
}

/** Mail a turn opens as its conversation's own ask, as Orca proved when it delivered it: reports to
 *  the Run the chat coordinates from workers its conversation's turns started, and answers to requests
 *  those turns sent other bots, the owner's answers to item questions those turns asked, and the runs
 *  of waits those turns made. Any other mail (another bot's own mail, other item mail, a worker an
 *  Orca-raised turn started) answers in Orca. */
export function isConversationReport(body: AgentJournalRenderItem['body']): boolean {
  if (body.kind !== 'message') {
    return false
  }
  // A wait's run whose wait its conversation's turn made answers where that turn did.
  if (
    body.origin === 'automation-run' &&
    readAutomationRunMessage(body.automationRun)?.toConversation
  ) {
    return true
  }
  const notice = orchestrationMailNotice(body.from)
  const senders = body.from?.senders ?? []
  // Only senders Orca proved; unknown lineage is any other chat's mail.
  return Boolean(
    notice &&
    senders.length > 0 &&
    senders.every(
      (sender) =>
        sender.toConversation && (sender.relation !== 'worker' || notice.mailbox.startsWith('run:'))
    )
  )
}

/** Whether a continuation message carries a report claim for this connector thread. */
export function claimsConversationReport(
  body: AgentJournalRenderItem['body'] | undefined,
  conversation: { source: string; externalId: string }
): boolean {
  if (body?.kind !== 'message') {
    return false
  }
  const report = body.connectorClaim?.reportConversation
  return (
    report !== undefined &&
    report.source === conversation.source &&
    report.externalId === conversation.externalId
  )
}

/** Whether a report-claimed continuation opener still matches every given non-home link. */
export function reportClaimMatches(
  opener: AgentJournalRenderItem | null | undefined,
  ...links: readonly (Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot'> | undefined)[]
): boolean {
  const body = opener?.body
  if (body?.kind !== 'message' || !body.connectorClaim?.reportConversation) {
    return true
  }
  return links.every(
    (link) =>
      link !== undefined && link.bot?.kind !== 'bot-chat' && claimsConversationReport(body, link)
  )
}

/** Whether a message opens a report turn (or a continuation of one) for this non-home thread link. */
export function opensConversationReport(
  body: AgentJournalRenderItem['body'] | undefined,
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot'>
): boolean {
  if (link.bot?.kind === 'bot-chat' || !body) {
    return false
  }
  return isConversationReport(body) || claimsConversationReport(body, link)
}

/** The single connector delivery id a turn opener answers (direct delivery, report mail, or continuation). */
export function openerAnswerDeliveryId(
  body: AgentJournalRenderItem['body'] | undefined,
  conversation: { source: string; externalId: string }
): string | undefined {
  if (body?.kind !== 'message') {
    return undefined
  }
  const matching = [
    ...(body.connectorDelivery ? [body.connectorDelivery] : []),
    ...(body.connectorClaim?.origin ?? [])
  ]
    .filter(
      (stamp) =>
        stamp.conversation.source === conversation.source &&
        stamp.conversation.externalId === conversation.externalId
    )
    .map((stamp) => stamp.deliveryId)
  if (matching.length > 0) {
    return new Set(matching).size === 1 ? matching[0] : undefined
  }
  if (claimsConversationReport(body, conversation)) {
    return body.connectorClaim?.reportAnswerDeliveryId
  }
  if (!isConversationReport(body)) {
    return undefined
  }
  const ids = (body.from?.senders ?? []).map((sender) => sender.answerDeliveryId)
  return ids.length > 0 && ids[0] && ids.every((id) => id === ids[0]) ? ids[0] : undefined
}

/** The request that work for `people` answers: the opener's, while they are the one person who asked it. */
export function askersDeliveryId(
  body: AgentJournalRenderItem['body'] | undefined,
  conversation: { source: string; externalId: string },
  people: readonly DispatchAsker[]
): string | undefined {
  if (body?.kind !== 'message' || !isOnePerson(people)) {
    return undefined
  }
  const { asker } = body
  const theirs =
    body.memorySource !== undefined ||
    // Mail and continues name no asker: what they answer was one person's when it was kept.
    (body.connectorDelivery
      ? asker !== undefined &&
        isOnePerson([...people, stampedPerson(asker, workspaceOfConversation(conversation))])
      : people.every(({ kind }) => kind !== 'unknown'))
  return theirs ? openerAnswerDeliveryId(body, conversation) : undefined
}

/** The requests of one conversation among a turn's delivery stamps. */
export function stampedRequests(
  stamps: readonly AgentJournalConnectorDelivery[],
  { source, externalId }: { source: string; externalId: string }
): string[] {
  return stamps
    .filter((s) => s.conversation.source === source && s.conversation.externalId === externalId)
    .flatMap((stamp) => [stamp.deliveryId, ...(stamp.carried ?? [])])
}

/** Whether `opener` is this conversation's own request, whose answer the reply outbox sends it. */
export function opensRequest(
  link: Pick<ExternalConversationLink, 'source' | 'externalId'>,
  opener: AgentJournalRenderItem | null
): boolean {
  return !!opener && stampedRequests(connectorReplyStampsOf(opener, [opener]), link).length > 0
}

/** The latest turn's opening message, by position: the fallback when its id can't be resolved. */
export function latestTurnOpener(
  items: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const body = item?.body
    // A message sent into a running turn joined it; the turn's opener comes before it.
    if (
      item &&
      isRootAgentJournalItem(item) &&
      body?.kind === 'message' &&
      body.role === 'user' &&
      item.turnScope?.kind !== 'turn'
    ) {
      return item
    }
  }
  return null
}
