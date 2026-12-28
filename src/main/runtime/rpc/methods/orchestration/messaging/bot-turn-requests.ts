/** The bot requests a chat's turn worked on, whatever mail brought it to them. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { botRequestsTurnAnswered } from '../../../../../bots/requests/bot-turn-answered-requests'
import { botRequestRecord, requestIdsOfMail } from './bot-request-record'
import { chatHandles } from './bot-status-waiting-ask'

const STILL_MAILED_TO_SQL = `SELECT id FROM messages
  WHERE id IN (SELECT value FROM json_each(?)) AND to_handle IN (SELECT value FROM json_each(?))`

/** The parent request answered by the child whose reply or notice this mail is, when this bot sent it. */
export function parentRequestOf(
  db: OrchestrationDb,
  botId: string,
  messageId: string
): string | null {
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
  const noticeIds = new Set<string>()
  /** A handover notice stands only for requests still this chat's: a later Home Chat settles the rest. */
  const requestIdsOf = (messageId: string): readonly string[] => {
    const ids = requestIdsOfMail(db, messageId)
    if (ids.length === 0 || ids[0] === messageId) {
      return ids
    }
    const own = db.db
      .prepare(STILL_MAILED_TO_SQL)
      .all(JSON.stringify(ids), handles)
      .flatMap(({ id }) => (typeof id === 'string' ? [id] : []))
    if (own.length > 0) {
      noticeIds.add(messageId)
    }
    return own
  }
  const requestIds = await botRequestsTurnAnswered(reads, turnId, requestIdsOf, {
    reportFallback,
    parentRequestOf: (messageId) => {
      turnMailIds.add(messageId)
      const parentId = parentRequestOf(db, botId, messageId)
      if (parentId) {
        wokenParentIds.add(parentId)
      }
      return parentId
    }
  })
  noticeIds.forEach((messageId) => turnMailIds.add(messageId))
  return { requestIds, noticeIds: [...noticeIds], turnMailIds, wokenParentIds }
}
