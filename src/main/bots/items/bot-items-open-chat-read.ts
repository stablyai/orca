// Indexed item reads by chat so handover and finished-chat close never scan unrelated chats.
import type SyncDatabase from '../../sqlite/sync-database'
import { peopleScope, type BotItemListQuery } from './bot-items-list-read'
import { itemColumns, itemRecordOf, optionalInteger, text } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'

const COLS = 'owner_bot_id, chat_id, last_activity_at, number, uid'
const TRIGGERS_SQL = `
  CREATE INDEX IF NOT EXISTS idx_open_chat_items_uid ON open_chat_items(uid);
  CREATE TRIGGER IF NOT EXISTS trg_open_chat_items_ins AFTER INSERT ON items WHEN NEW.status NOT IN ('done', 'canceled')
  BEGIN INSERT OR IGNORE INTO open_chat_items(${COLS}) VALUES (NEW.owner_bot_id, NEW.chat_id, NEW.last_activity_at, NEW.number, NEW.uid); END;
  CREATE TRIGGER IF NOT EXISTS trg_open_chat_items_del AFTER DELETE ON items
  BEGIN DELETE FROM open_chat_items WHERE uid = OLD.uid; END;
  CREATE TRIGGER IF NOT EXISTS trg_open_chat_items_upd AFTER UPDATE OF owner_bot_id, chat_id, last_activity_at, number, status ON items
  BEGIN
    DELETE FROM open_chat_items WHERE uid = OLD.uid;
    INSERT OR IGNORE INTO open_chat_items(${COLS}) SELECT NEW.owner_bot_id, NEW.chat_id, NEW.last_activity_at, NEW.number, NEW.uid WHERE NEW.status NOT IN ('done', 'canceled');
  END;
`
const state = new WeakMap<SyncDatabase, 'ready' | 'missing'>()

function ensureOpenChatItems(db: SyncDatabase, canMutate: boolean): boolean {
  const cached = state.get(db)
  if (cached !== undefined) {
    return cached === 'ready'
  }
  const exists = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'open_chat_items'")
      .get()
  )
  if (!exists) {
    if (!canMutate) {
      state.set(db, 'missing')
      return false
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS open_chat_items (owner_bot_id TEXT NOT NULL, chat_id TEXT NOT NULL, last_activity_at INTEGER NOT NULL, number INTEGER NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (owner_bot_id, chat_id, last_activity_at DESC, number DESC, uid)) WITHOUT ROWID;
        WITH RECURSIVE owners(owner_bot_id) AS (SELECT MIN(owner_bot_id) FROM items UNION ALL SELECT (SELECT MIN(owner_bot_id) FROM items WHERE owner_bot_id > owners.owner_bot_id) FROM owners WHERE owners.owner_bot_id IS NOT NULL)
        INSERT OR IGNORE INTO open_chat_items(${COLS}) SELECT i.owner_bot_id, i.chat_id, i.last_activity_at, i.number, i.uid FROM owners AS o JOIN items AS i ON i.owner_bot_id = o.owner_bot_id AND i.status IN ('planned', 'working', 'waiting', 'needs_you') WHERE o.owner_bot_id IS NOT NULL;
        ${TRIGGERS_SQL}
      `)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } else if (canMutate) {
    db.exec(TRIGGERS_SQL)
  }
  state.set(db, 'ready')
  return true
}

export function readOpenChatBotItems(
  db: SyncDatabase,
  canMutate: boolean,
  botId: string,
  chatIds: readonly string[],
  limit: number
): { items: BotItemRecord[]; total: number } {
  if (chatIds.length === 0) {
    return { items: [], total: 0 }
  }
  const cj = JSON.stringify(chatIds)
  const columns = itemColumns(canMutate)
  const indexed = ensureOpenChatItems(db, canMutate)
  const countSql = indexed
    ? `SELECT COUNT(*) AS total FROM open_chat_items WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?))`
    : `SELECT COUNT(*) AS total FROM items WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?)) AND status NOT IN ('done', 'canceled')`
  const total = Number(db.prepare(countSql).get(botId, cj)?.total ?? 0)
  if (total === 0 || limit <= 0) {
    return { items: [], total }
  }
  const pageSql = indexed
    ? `SELECT ${columns.joined} FROM open_chat_items AS o JOIN items AS i ON i.uid = o.uid WHERE o.owner_bot_id = ? AND o.chat_id IN (SELECT value FROM json_each(?)) ORDER BY o.last_activity_at DESC, o.number DESC LIMIT ?`
    : `SELECT ${columns.item} FROM items WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?)) AND status NOT IN ('done', 'canceled') ORDER BY last_activity_at DESC, number DESC LIMIT ?`
  return { items: db.prepare(pageSql).all(botId, cj, limit).map(itemRecordOf), total }
}

/** Which of `chatIds` hold an open item of `botId`'s (by `idx_items_owner_chat`), and when each
 *  one's newest closed item closed. */
export function readChatsHoldingItems(
  db: SyncDatabase,
  canMutate: boolean,
  botId: string,
  chatIds: readonly string[]
): { withOpenItems: string[]; lastClosedAt: Record<string, number> } {
  if (chatIds.length === 0) {
    return { withOpenItems: [], lastClosedAt: {} }
  }
  const cj = JSON.stringify(chatIds)
  const openSql = ensureOpenChatItems(db, canMutate)
    ? `SELECT DISTINCT chat_id FROM open_chat_items WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?))`
    : `SELECT DISTINCT chat_id FROM items WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?)) AND status NOT IN ('done', 'canceled')`
  const closed = db
    .prepare(
      `SELECT chat_id, MAX(closed_at) AS closed_at FROM items WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?)) GROUP BY chat_id`
    )
    .all(botId, cj)
  const lastClosedAt: Record<string, number> = {}
  for (const row of closed) {
    const at = optionalInteger(row, 'closed_at')
    if (at !== null) {
      lastClosedAt[text(row, 'chat_id')] = at
    }
  }
  return {
    withOpenItems: db
      .prepare(openSql)
      .all(botId, cj)
      .map((row) => text(row, 'chat_id')),
    lastClosedAt
  }
}

/** Chats of `botId` holding an open, unsnoozed `needs_you` item, plus earliest future snooze expiry and remaining ms. */
export function readNeedsYouChatState(
  db: SyncDatabase,
  botId: string,
  now: number,
  people?: Pick<BotItemListQuery, 'actsForAccounts'>
): {
  chatIds: string[]
  snoozedByChat?: { chatId: string; wakeAt: number }[]
  nextWakeAt?: number
  nextWakeInMs?: number
} {
  const person = peopleScope(people ?? {})
  const chatIds = db
    .prepare(
      `SELECT DISTINCT chat_id FROM items
       WHERE status = 'needs_you' AND owner_bot_id = ?
         AND (snoozed_until IS NULL OR snoozed_until <= ?)${person.sql}`
    )
    .all(botId, now, ...person.args)
    .map((row) => text(row, 'chat_id'))
  const snoozedByChat = db
    .prepare(
      `SELECT chat_id, MIN(snoozed_until) AS at FROM items
       WHERE status = 'needs_you' AND owner_bot_id = ? AND snoozed_until > ?${person.sql}
       GROUP BY chat_id`
    )
    .all(botId, now, ...person.args)
    .flatMap((row) => {
      const wakeAt = optionalInteger(row, 'at')
      return wakeAt !== null ? [{ chatId: text(row, 'chat_id'), wakeAt }] : []
    })
  let nextWakeAt: number | undefined
  for (const entry of snoozedByChat) {
    if (nextWakeAt === undefined || entry.wakeAt < nextWakeAt) {
      nextWakeAt = entry.wakeAt
    }
  }
  return nextWakeAt !== undefined
    ? {
        chatIds,
        snoozedByChat,
        nextWakeAt,
        nextWakeInMs: Math.max(0, nextWakeAt - now)
      }
    : { chatIds }
}
