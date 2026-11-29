// How a chat turn's end reaches its conversation, once whom it answers is known.
import type { ConnectorTurnOrigin } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ChatNews } from './external-conversation-chat'
import type { ChatTurnsDeps, OwnDeliveries } from './external-conversation-chat-turns-deps'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { LinkedConversation } from './external-conversation-links'
import { promptRaisedBy } from './external-conversation-prompt-audience'
import { turnLeave } from './external-conversation-thread-leaves'
import type { ToldWorkLinks } from './external-conversation-told-work-links'
import { isConversationReport } from './external-conversation-turn-opener'
import { chatTurnFor } from './external-conversation-turn-state'
import type { ConversationWorkers } from './external-conversation-workers'
import {
  endAdoptedTurn,
  endMirroredTurn,
  endRepliedTurn,
  legacyTurnWords,
  readOnce,
  turnFailure,
  turnReply,
  type ChatTurnEnd,
  type SlackMirrorTurn
} from './external-conversation-turn-ends'

/** Whom a turn's own rows say it answered: the deliveries they name (its opener's, a continuation's
 *  claimed ones, each steer's), and whether one names this conversation. Null when they can't say:
 *  its row or its opener unread, so no message by position stands in for them. */
export function ownDeliveries(turn: EndedChatTurn, link: ExternalConversationLink): OwnDeliveries {
  if (!turn.turnItemId || turn.opener === undefined || !turn.answeredRows) {
    return null
  }
  const named = (conversation: { source: string; externalId: string }) =>
    conversation.source === link.source && conversation.externalId === link.externalId
  return {
    answered: Boolean(
      turn.stamps?.some((stamp) => named(stamp.conversation)) ||
      turn.connectorMessages?.some((message) => named(message.conversation))
    ),
    deliveryIds: (turn.stamps ?? []).flatMap((stamp) => [
      stamp.deliveryId,
      ...(stamp.carried ?? [])
    ]),
    rows: turn.answeredRows
  }
}

/** An owed end whose rows can't say whom it answered: no route may speak for it (its mirror, an
 *  adopted thread, the reply outbox, the thread), so it only lets its thread leave go. */
export function endUnattributedTurn(
  deps: Pick<ChatTurnsDeps, 'leaveLines'>,
  turnEnd: TurnEndFacts
): void {
  const { linked, ended, live } = turnEnd
  turnLeave(linked.link, ended.turnId, deps.leaveLines, live).settle()
}

/** The ended turn as ChatTurns closed it: its pane, link, end event, and whether it is still current. */
export type TurnEndFacts = {
  paneKey: string
  linked: LinkedConversation
  ended: ChatTurnEnd['ended']
  adopted: boolean
  mirrored: SlackMirrorTurn | null | undefined
  live: () => boolean
}

/** `heard`: the conversation heard of this turn, so its end tells it what the turn said. */
export function endChatTurn(
  {
    deps,
    workers,
    toldLinks
  }: {
    deps: ChatTurnsDeps
    workers: ConversationWorkers
    toldLinks: ToldWorkLinks
  },
  news: Extract<ChatNews, { kind: 'turn-ended' }>,
  turnEnd: TurnEndFacts,
  origin: ConnectorTurnOrigin,
  heard: boolean
): void {
  const { paneKey, linked, ended, adopted, mirrored, live } = turnEnd
  const shared = linked.link.bot?.kind === 'bot-chat'
  const end: ChatTurnEnd = {
    ended,
    news,
    agent: linked.link.agent,
    emit: deps.emit,
    turnFor: chatTurnFor(origin, deps.actsForOf?.(news.sessionId)),
    workersChecked: () => workers.check(paneKey, 'turn-ended', ended.turnId),
    current: live,
    leave: turnLeave(linked.link, ended.turnId, deps.leaveLines, live)
  }
  // A synced Orca-typed turn the thread didn't hear posts its reply too.
  if (mirrored && !heard) {
    return endMirroredTurn(end, mirrored)
  }
  // Someone in the thread spoke during it: the thread mirrors the chat, so it gets the answer
  // whatever opened the turn.
  if (adopted && !heard) {
    end.leave.settle()
    return endAdoptedTurn(end, deps.promptsAudience)
  }
  // A turn begun in Orca never reached the conversation, so its end doesn't either.
  if (shared && !heard) {
    return end.leave.settle()
  }
  void news.readTurn().then(async (turn) => {
    const reply = turnReply(linked.link, turn)
    const links = readOnce(() => toldLinks.next(paneKey, linked.link))
    const fill = deps.replyFill?.()
    const replied = await endRepliedTurn(end, turn, linked.link, links, fill)
    if (replied === 'told') {
      return
    }
    const words = legacyTurnWords(turn, linked.link, replied, reply)
    // Mail finishing what its conversation asked (its workers' reports, another bot's answer to its
    // request) woke the chat, so the answer goes back there; other mail is answered in Orca.
    const opener = turn.opener ?? turn.latestOpener
    const reported =
      origin === 'local' && !shared && Boolean(opener && isConversationReport(opener.body))
    if (!heard && !reported) {
      // No one in the thread asked: a bot's turn Orca raised tells how it went, never what it said.
      if (linked.link.bot && promptRaisedBy(linked.link, turn.opener ?? null) === 'orca') {
        endAdoptedTurn(end, deps.promptsAudience, turn)
      }
      return end.leave.settle()
    }
    const [workLinks] = await Promise.all([links(), end.workersChecked()])
    if (!live()) {
      return
    }
    // Owner words steered in and posted to the thread go before the answer.
    ;(mirrored ? mirrored.release : deps.emit)({
      ...ended,
      ...end.turnFor(turn),
      origin: reported ? 'delivery' : origin,
      ...(words ? { lastAssistantMessage: words } : {}),
      ...turnFailure(end, turn),
      ...(workLinks.length > 0 ? { links: workLinks } : {})
    })
    end.leave.settle(mirrored ? 'held' : 'end')
  })
}
