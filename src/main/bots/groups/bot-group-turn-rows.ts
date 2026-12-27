import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { quietBotResultText } from '../../../shared/bot-quiet-result'
import {
  botGroupCompletedText,
  isBotGroupMemberSession,
  MOVED_GROUP_TURN,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import { botGroupTurnEndFields } from '../../../shared/bots/groups/bot-group-turn-end'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import { botChatReads } from '../chats/bot-chat-reads'
import type { BotGroupRuntime } from './bot-group-runtime'

const BOT_GROUP_PAGE_REPLY_LIMIT = 4_000

/** Keep archived journals behind turnRows while preserving old records' reply and end summaries. */
function presentBotGroupPageTurn({ frozenItems, ...turn }: BotGroupTurn): BotGroupTurn {
  const lifecycle = frozenItems?.find((item) => item.body.kind === 'turn')
  if (frozenItems && lifecycle?.body.kind === 'turn' && lifecycle.body.state !== 'running') {
    const end = botGroupTurnEndFields(lifecycle)
    if (turn.reply === undefined) {
      turn.reply = botGroupCompletedText(frozenItems)
    }
    if (turn.outcome === undefined && end.outcome !== undefined) {
      turn.outcome = end.outcome
    }
    if (turn.durationMs === undefined && end.durationMs !== undefined) {
      turn.durationMs = end.durationMs
    }
    if (turn.endedAt === undefined && end.endedAt !== undefined) {
      turn.endedAt = end.endedAt
    }
  }
  if (turn.operationId.endsWith(MOVED_GROUP_TURN)) {
    turn.operationId = turn.operationId.slice(0, -MOVED_GROUP_TURN.length)
  }
  if (typeof turn.reply !== 'string') {
    return turn
  }
  const visible = quietBotResultText(turn.reply)
  const next = visible ? ellipsizeCodeUnits(visible, BOT_GROUP_PAGE_REPLY_LIMIT) : null
  return next === turn.reply ? turn : { ...turn, reply: next }
}

/** Whether a hand-off was answered on a later line, which takes this one's place and id. */
const answeredBelow = ({ author, turns }: BotGroupMessage): boolean =>
  author.kind === 'bot' &&
  turns.length > 0 &&
  turns.every(({ operationId }) => operationId.endsWith(MOVED_GROUP_TURN))

/** A page's lines as clients show them. Clients that don't know moved turns would draw a hand-off
 *  at both of its places. */
export function presentBotGroupPage(messages: readonly BotGroupMessage[]): BotGroupMessage[] {
  const shown = messages.filter((message) => !answeredBelow(message))
  // Never empty: clients ask for older pages from a page's first line.
  return (shown.length ? shown : messages).map(presentBotGroupPageMessage)
}

/** The hand-off's own id on its answer posted below, so a client that shows the line moves it. */
function pageLineId({ id, requester, parentOperationIds, turns }: BotGroupMessage): string {
  const [asked] = parentOperationIds ?? []
  const [turn] = turns
  return id.startsWith('reply:') && requester && asked && turn
    ? `handoff:${asked}:${turn.botId}`
    : id
}

/** Strip internal flags and archived journals, and bound turn reply previews for a room page. */
export function presentBotGroupPageMessage({
  mailFollowUp: _mailFollowUp,
  ...message
}: BotGroupMessage): BotGroupMessage {
  const {
    rootRequestId: _root,
    rootSequence: _sequence,
    parentOperationIds: _parents,
    ...standing
  } = message
  return {
    ...(message.serves ? standing : message),
    id: pageLineId(message),
    turns: message.turns.map(presentBotGroupPageTurn)
  }
}

/** One turn's journal rows, resolved through the room's stored operation rather than a client sessionId. */
export async function readBotGroupTurnRows(
  groups: BotGroupRuntime,
  groupId: string,
  operationId: string,
  threadId?: string,
  signal?: AbortSignal
): Promise<AgentJournalRenderItem[]> {
  signal?.throwIfAborted()
  groups.store.room(groupId, threadId)
  const message = groups.store.operationMessage(operationId)
  if (!message || message.groupId !== groupId || message.threadId !== threadId) {
    return []
  }
  const turn = message.turns.find((candidate) => candidate.operationId === operationId)
  if (!turn) {
    return []
  }
  if (turn.frozenItems) {
    return turn.frozenItems
  }
  if (!isBotGroupMemberSession(turn.sessionId)) {
    return []
  }
  const items = await botChatReads(groups.runtime).turnItems(
    turn.sessionId,
    [turn],
    signal,
    botGroupRoomTakesOver(groups, message)
  )
  return items.get(operationId)?.items ?? []
}
