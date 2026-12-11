// A bot chat's open async question rides the item ask the chat makes; the owner's answer to that ask,
// or to a later ask on the item that replaced it, settles it in the chat (bots-items-mail.ts).
import { parseBotItemEventId } from '../../shared/bots/bot-items'
import type SyncDatabase from '../sqlite/sync-database'

/** A chat's async question (its journal row) that a bot's item ask carries. */
export type BotItemChatQuestion = { sessionId: string; itemId: string }

export function isBotItemChatQuestion(value: unknown): value is BotItemChatQuestion {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    'itemId' in value &&
    typeof value.itemId === 'string'
  )
}

/** For the owner's answer to ask `answers`: the chat questions that ask and the asks it replaced
 *  since the owner's previous answer carry, oldest first (skips only move forward). */
export function chatQuestionsAnswered(
  db: SyncDatabase,
  uid: string,
  answers: string | undefined
): { chatQuestions?: BotItemChatQuestion[] } {
  const ask = answers === undefined ? null : parseBotItemEventId(answers)
  const chatQuestions =
    ask === null
      ? []
      : db
          .prepare(
            `SELECT json_extract(data, '$.chatQuestion.sessionId') AS sessionId,
                    json_extract(data, '$.chatQuestion.itemId') AS itemId
               FROM item_events
              WHERE item_uid = ? AND id <= ? AND kind = 'commented'
                AND json_extract(actor, '$.kind') = 'bot'
                AND json_extract(data, '$.chatQuestion') IS NOT NULL
                AND id > COALESCE((SELECT MAX(id) FROM item_events
                  WHERE item_uid = ? AND id < ? AND kind = 'commented'
                    AND json_extract(actor, '$.kind') = 'owner'
                    AND json_extract(data, '$.answers') IS NOT NULL), 0)
              ORDER BY id`
          )
          .all(uid, ask, uid, ask)
          .filter(isBotItemChatQuestion)
  return chatQuestions.length > 0 ? { chatQuestions } : {}
}
