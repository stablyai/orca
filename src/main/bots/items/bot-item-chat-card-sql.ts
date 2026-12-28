// An item's chat card, kept on its `made` event: the chat it was started in and the message posted there.
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { botItemEventId } from '#shared/bots/items/bot-items'
import type SyncDatabase from '../../sqlite/sync-database'

const Id = lazyZodSchema(() => z.string().min(1).max(256))
const OriginSchema = lazyZodSchema(() =>
  z.object({
    source: z.enum(['lark', 'telegram']),
    externalId: Id,
    botId: Id,
    rootChatId: Id
  })
)
const PostedSchema = lazyZodSchema(() =>
  z.object({ ask: z.number().int().positive(), ref: Id, open: z.boolean() })
)

/** The chat whose person started the item, as recorded when it was added. */
export type BotItemChatOrigin = z.infer<typeof OriginSchema>
/** The question last posted there, its message, and whether that card still takes an answer. */
export type BotItemPostedCard = z.infer<typeof PostedSchema>

export type BotItemCardAnswer = { text: string; requestId: string }

const MADE = "kind = 'made' AND json_extract(data, '$.chatOrigin') IS NOT NULL"

/** The index the reads below go by, so they never walk every event. */
export const ensureChatOriginIndex = (db: SyncDatabase): void =>
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_item_events_chat_origin ON item_events(item_uid) WHERE ${MADE}`
  )

export function readItemChatCard(
  db: SyncDatabase,
  uid: string
): {
  origin: BotItemChatOrigin
  posted: BotItemPostedCard | null
  /** The comment that answered the posted question. */
  answer: BotItemCardAnswer | null
} | null {
  const row = db
    .prepare(
      `SELECT json_extract(data, '$.chatOrigin') AS origin, json_extract(data, '$.chatCard') AS posted
         FROM item_events WHERE item_uid = ? AND ${MADE} ORDER BY id LIMIT 1`
    )
    .get(uid)
  const read = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : null)
  const origin = OriginSchema.safeParse(read(row?.origin)).data
  if (!origin) {
    return null
  }
  const posted = PostedSchema.safeParse(read(row?.posted)).data ?? null
  const answer =
    posted &&
    db
      .prepare(
        `SELECT json_extract(data, '$.text') AS text, json_extract(data, '$.requestId') AS request
           FROM item_events WHERE item_uid = ? AND id > ? AND kind = 'commented'
           AND json_extract(data, '$.answers') = ? ORDER BY id LIMIT 1`
      )
      .get(uid, posted.ask, botItemEventId(posted.ask))
  return {
    origin,
    posted,
    answer: answer ? { text: String(answer.text), requestId: String(answer.request) } : null
  }
}

export const writeItemChatCard = (db: SyncDatabase, uid: string, card: BotItemPostedCard): void =>
  void db
    .prepare(
      `UPDATE item_events SET data = json_set(data, '$.chatCard', json(?)) WHERE item_uid = ? AND ${MADE}`
    )
    .run(JSON.stringify(card), uid)

/** Items whose card may be out of date, in one chat or all: waiting on an answer, or shown open. */
export const readChatCardUids = (db: SyncDatabase, externalId?: string): string[] =>
  db
    .prepare(
      `SELECT items.uid FROM items JOIN item_events ON item_uid = items.uid AND ${MADE}
        WHERE (items.status = 'needs_you' OR json_extract(data, '$.chatCard.open') = 1)
          AND (? IS NULL OR json_extract(data, '$.chatOrigin.externalId') = ?)`
    )
    .all(externalId ?? null, externalId ?? null)
    .map((row) => String(row.uid))
