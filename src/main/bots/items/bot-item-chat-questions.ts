// A bot chat's open async question rides the item ask the chat makes; the owner's answer that leaves
// that ask, or a later one that replaced it, no open line settles it in the chat (rpc/methods/bots/items/items-mail.ts).
import { parseBotItemEventId } from '../../../shared/bots/items/bot-items'
import type SyncDatabase from '../../sqlite/sync-database'
import { askOnceAnswered } from './bot-item-waiting-ask-keep'
import { isBotItemChatQuestion, type BotItemChatQuestion } from './bot-items-input'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** For the owner's answer to ask `answer.answers`: the chat questions that ask and the asks it
 *  replaced carry, oldest first (skips only move forward); none while a line of it stays open, as
 *  Skip closes a whole row. An earlier answer that named some, or a move no answer made (a close
 *  too), ended the asks before it (bot-item-question-answers.ts). */
export function chatQuestionsAnswered(
  db: SyncDatabase,
  uid: string,
  answer: { answers?: string }
): { chatQuestions?: BotItemChatQuestion[] } {
  const ask = answer.answers === undefined ? null : parseBotItemEventId(answer.answers)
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
                  WHERE item_uid = ? AND id < ? AND (
                    (kind = 'commented' AND json_extract(actor, '$.kind') = 'owner'
                      AND json_extract(data, '$.chatQuestions') IS NOT NULL)
                    OR (kind = 'status' AND json_extract(data, '$.to') != 'needs_you'
                      AND json_extract(data, '$.cause') IS NOT 'answer'))), 0)
              ORDER BY id`
          )
          .all(uid, ask, uid, ask)
          .filter(isBotItemChatQuestion)
  return ask !== null && chatQuestions.length > 0 && !askOnceAnswered(db, uid, ask, answer)?.waiting
    ? { chatQuestions }
    : {}
}

/** The other chat of the item's bot whose question `event` answers; null once a bot took the item over. */
export function askingSiblingChat(
  db: SyncDatabase,
  event: BotItemEventRecord,
  item: BotItemRecord
): string | null {
  const { answers } = event.data
  const ask = typeof answers === 'string' ? parseBotItemEventId(answers) : null
  return siblingChatOfAsk(db, ask, item)
}

export function siblingChatOfAsk(
  db: SyncDatabase,
  ask: number | null,
  item: BotItemRecord
): string | null {
  if (ask === null) {
    return null
  }
  const asker = db
    .prepare(
      `SELECT json_extract(actor, '$.chatId') AS chatId FROM item_events
        WHERE id = ? AND json_extract(actor, '$.kind') = 'bot'
          AND json_extract(actor, '$.botId') = ?
          AND NOT EXISTS (SELECT 1 FROM item_events WHERE item_uid = ? AND id > ?
            AND kind = 'reassigned' AND json_extract(data, '$.to.kind') = 'bot')`
    )
    .get(ask, item.ownerBotId, item.uid, ask)
  return typeof asker?.chatId === 'string' && asker.chatId !== item.chatId ? asker.chatId : null
}
