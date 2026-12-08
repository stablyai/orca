import { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnOpener,
  type AgentJournalTurnOpenerRows
} from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionJournalReads } from '../native-chat/agent-session-journal/journal-reads'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/journal-turn-opener-rows'
import { readAutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { connectorReplyWords } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { connectorPostAttempts } from './connector-post-attempts'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import { legacyTurnWords, turnReply, type RepliedTurnEnd } from './external-conversation-turn-ends'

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

/** The ended turn's opener; undefined (unknown, never another turn's) when its aliases can't be read. */
export async function readEndedChatTurnOpener(
  reads: () => Promise<Pick<AgentSessionJournalReads, 'canonicalItemIds'>>,
  items: readonly AgentJournalRenderItem[],
  turnId: string
): Promise<AgentJournalRenderItem | null | undefined> {
  const rows = await reads()
    .then((journal) => readJournalTurnOpenerRows(journal, items))
    .catch(() => null)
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
  link: { source: string; externalId: string; bot?: ExternalConversationLink['bot'] }
): boolean {
  if (link.bot?.kind === 'bot-chat' || !body) {
    return false
  }
  return isConversationReport(body) || claimsConversationReport(body, link)
}

/** Whether a background task's launching-turn opener belonged to this non-home connector thread. */
export function opensConversationOrigin(
  body: AgentJournalRenderItem['body'] | undefined,
  link: { source: string; externalId: string; bot?: ExternalConversationLink['bot'] }
): boolean {
  if (link.bot?.kind === 'bot-chat' || body?.kind !== 'message') {
    return false
  }
  const same = (c: { source: string; externalId: string } | undefined) =>
    c?.source === link.source && c.externalId === link.externalId
  const named = Boolean(
    body.connectorConversation ||
    body.connectorDelivery?.conversation ||
    body.connectorClaim?.origin.length
  )
  return (
    same(body.connectorConversation) ||
    same(body.connectorDelivery?.conversation) ||
    Boolean(body.connectorClaim?.origin.some((s) => same(s.conversation))) ||
    (!link.bot && !named && body.origin === 'connector') ||
    opensConversationReport(body, link)
  )
}

/** Background-origin follow-up status, reply words, and live-link claim check for an ended turn. */
export function resolveOriginTurnEnd(
  turn: EndedChatTurn,
  link: ExternalConversationLink,
  origin: 'delivery' | 'local',
  paneKey: string,
  ended: { turnId: number | null; at: number },
  at: number
): {
  reported: boolean
  words: (replied: Exclude<RepliedTurnEnd, 'told'>) => string | null
  matches: (current?: ExternalConversationLink) => boolean
} {
  const opener = turn.opener ?? turn.latestOpener
  const matched =
    origin === 'local' &&
    link.bot?.kind !== 'bot-chat' &&
    opensConversationOrigin(turn.originOpener?.body, link)
  const originReported = matched && !turn.turnHasLocalSteer
  if (originReported && ended.turnId === null) {
    ended.turnId = turn.turnStartedAt ?? at
  }
  const reported =
    originReported ||
    (origin === 'local' &&
      link.bot?.kind !== 'bot-chat' &&
      opensConversationReport(opener?.body, link))
  return {
    reported,
    words: (replied) => {
      if (!matched) {
        return legacyTurnWords(turn, link, replied, turnReply(link, turn))
      }
      if (!originReported) {
        return null
      }
      const start = Math.min(ended.turnId ?? Infinity, turn.turnStartedAt ?? Infinity)
      if (
        Number.isFinite(start) &&
        connectorPostAttempts.since(paneKey, start, ended.at, link.externalId)
      ) {
        return null
      }
      return connectorReplyWords((link.bot ? turn.turnBotProse : turn.turnProse) ?? '', {
        bot: Boolean(link.bot)
      })
    },
    matches: (current) =>
      reportClaimMatches(opener, link, current) &&
      (!matched ||
        (current !== undefined && opensConversationOrigin(turn.originOpener?.body, current)))
  }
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
