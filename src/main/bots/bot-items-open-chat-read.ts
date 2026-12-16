// Indexed item reads by chat so handover and finished-chat close never scan unrelated chats.
import type SyncDatabase from '../sqlite/sync-database'
import { itemColumns, itemRecordOf, optionalInteger, statusOf, text } from './bot-items-rows'
import type { BotItemRecord, BotItemSource } from './bot-items-schema'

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

/** Moves open items of `botId` in `fromChatIds` to `toChat` in the caller's transaction. */
export function rebindOpenChatBotItems(
  db: SyncDatabase,
  botId: string,
  fromChatIds: readonly string[],
  toChat: { chatId: string; source: BotItemSource },
  now: number
): Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'number' | 'title' | 'status'>[] {
  if (fromChatIds.length === 0) {
    return []
  }
  const rows = db
    .prepare(
      `SELECT uid, owner_bot_id, number, title, status FROM items
       WHERE owner_bot_id = ? AND chat_id IN (SELECT value FROM json_each(?))
         AND chat_id != ? AND status NOT IN ('done', 'canceled')`
    )
    .all(botId, JSON.stringify(fromChatIds), toChat.chatId)
  if (rows.length === 0) {
    return []
  }
  const source = JSON.stringify(toChat.source)
  const update = db.prepare(
    'UPDATE items SET chat_id = ?, source = ?, version = version + 1, updated_at = ? WHERE uid = ?'
  )
  return rows.map((row) => {
    const uid = String(row.uid)
    update.run(toChat.chatId, source, now, uid)
    return {
      uid,
      ownerBotId: String(row.owner_bot_id),
      number: Number(row.number),
      title: String(row.title),
      status: statusOf(row.status)
    }
  })
}
