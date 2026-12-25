/** The bot requests a chat's turn worked on, whatever mail brought it to them. */

import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../../../orchestration/db/messages/message-orca-provenance'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { botRequestsTurnAnswered } from '../../../../../bots/bot-turn-answered-requests'
import { botRequestRecord } from './bot-request-record'
import { chatHandles } from './bot-status-waiting-ask'

// No caller can send as the notice's sender, so its list is Orca's own.
const HANDED_OVER_SQL = `SELECT r.message_id AS id FROM messages n
  CROSS JOIN json_each(n.payload, '$.incomingRequestIds') listed
  CROSS JOIN bot_requests r ON r.message_id = listed.value
  CROSS JOIN messages m ON m.id = r.message_id
  WHERE n.id = ?1 AND n.from_handle = ?2 AND r.to_bot_id = ?3
    AND m.to_handle IN (SELECT value FROM json_each(?4))`

/** The parent request answered by the child whose reply or notice this mail is, when this bot sent it. */
function parentRequestOf(db: OrchestrationDb, botId: string, messageId: string): string | null {
  // Select only reply_to and thread_id by PK — avoids hydrating message bodies.
  const row = db.db.prepare('SELECT reply_to, thread_id FROM messages WHERE id = ?').get(messageId)
  const childId =
    typeof row?.reply_to === 'string'
      ? row.reply_to
      : typeof row?.thread_id === 'string'
        ? row.thread_id
        : null
  const child = childId ? botRequestRecord(db, childId) : null
  return child?.fromBotId === botId ? (child.answersRequest ?? null) : null
}

export async function readBotTurnRequests(
  db: OrchestrationDb,
  reads: Parameters<typeof botRequestsTurnAnswered>[0],
  {
    botId,
    sessionId,
    turnId,
    reportFallback
  }: { botId: string; sessionId: string; turnId: string; reportFallback: boolean }
): Promise<{
  requestIds: string[]
  /** Handover notices among the turn's mail, each standing for the requests it lists. */
  noticeIds: string[]
  /** Mail the turn took besides requests. */
  turnMailIds: Set<string>
  wokenParentIds: Set<string>
}> {
  const wokenParentIds = new Set<string>()
  const turnMailIds = new Set<string>()
  const handles = JSON.stringify(chatHandles(sessionId))
  const isRequest = (messageId: string) => db.getBotRequest(messageId) !== undefined
  /** Requests a replaced Home Chat had read, listed by its handover notice and still this chat's. */
  const handedOver = (messageId: string): string[] =>
    db.db
      .prepare(HANDED_OVER_SQL)
      .all(messageId, BOT_SIDE_CHAT_NOTICE_SENDER, botId, handles)
      .flatMap(({ id }) => (typeof id === 'string' ? [id] : []))
  const mailIds = await botRequestsTurnAnswered(
    reads,
    turnId,
    (messageId) => isRequest(messageId) || handedOver(messageId).length > 0,
    {
      reportFallback,
      parentRequestOf: (messageId) => {
        turnMailIds.add(messageId)
        const parentId = parentRequestOf(db, botId, messageId)
        if (parentId) {
          wokenParentIds.add(parentId)
        }
        return parentId
      }
    }
  )
  const noticeIds = mailIds.filter((messageId) => !isRequest(messageId))
  noticeIds.forEach((messageId) => turnMailIds.add(messageId))
  const requestIds = mailIds.flatMap((id) => (noticeIds.includes(id) ? handedOver(id) : [id]))
  return { requestIds: [...new Set(requestIds)], noticeIds, turnMailIds, wokenParentIds }
}
