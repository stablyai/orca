import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { quietBotResultText } from '../../shared/bot-quiet-result'
import {
  isBotGroupMemberSession,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import { ellipsizeCodeUnits } from '../../shared/text/surrogate-safe-text-slice'
import { botChatReads } from './bot-chat-reads'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botGroupReportId } from '../../shared/bots/bot-group-report'
import { sameBotGroupRoom } from '../../shared/bots/bot-group-display-placement'

const BOT_GROUP_PAGE_REPLY_LIMIT = 4_000

/** Bound a room-page turn's saved reply preview without stripping its outcome or duration. */
function presentBotGroupPageTurn(turn: BotGroupTurn): BotGroupTurn {
  if (typeof turn.reply !== 'string') {
    return turn
  }
  const visible = quietBotResultText(turn.reply)
  const next = visible ? ellipsizeCodeUnits(visible, BOT_GROUP_PAGE_REPLY_LIMIT) : null
  return next === turn.reply ? turn : { ...turn, reply: next }
}

/** Strip internal mailFollowUp flags and bound saved turn reply previews for a room page. */
export function presentBotGroupPageMessage(
  groups: BotGroupRuntime,
  { mailFollowUp: _mailFollowUp, ...message }: BotGroupMessage
): BotGroupMessage {
  const { reportOperationId } = message
  const source = reportOperationId ? groups.store.operationMessage(reportOperationId) : null
  const reportSource = source && sameBotGroupRoom(source, message) ? source : undefined
  const report = reportSource?.turns.find(({ operationId }) => operationId === reportOperationId)
  const turns = message.turns.filter(
    ({ operationId }) =>
      !(message.automationRun || message.fromItems || message.fromReports) ||
      !groups.store.message(botGroupReportId(operationId))
  )
  return {
    ...message,
    ...(reportSource ? { reportSourceMessageId: reportSource.id } : {}),
    turns: (report ? [report, ...turns] : turns).map(presentBotGroupPageTurn)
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
  const items = await botChatReads(groups.runtime).turnItems(turn.sessionId, [turn], signal)
  return items.get(operationId) ?? []
}
