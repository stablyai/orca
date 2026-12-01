// Durable SQLite store for active item-scoped work sessions and their pending deliveries, so a
// restart mid-turn preserves item ownership, item snapshot injection, and owed Home replies.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { ItemTurnMailReason } from './bot-item-turn-eligibility'

export type StoredItemTurnDelivery = {
  deliveryKey: string
  operationId: string
  messageIds: string[]
  reason: ItemTurnMailReason
  itemUid: string
  itemNumber: number
  itemTitle: string
  admittedAt: number
}

export type StoredItemTurnSession = {
  sessionId: string
  botId: string
  itemUid: string
  itemNumber: number
  itemTitle: string
  homeSessionId: string
  oweOwnerReply: boolean
  deliveries: StoredItemTurnDelivery[]
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_item_turns (
  session_id      TEXT PRIMARY KEY,
  bot_id          TEXT NOT NULL,
  item_uid        TEXT NOT NULL,
  item_number     INTEGER NOT NULL,
  item_title      TEXT NOT NULL,
  home_session_id TEXT NOT NULL,
  owe_owner_reply INTEGER NOT NULL,
  deliveries_json TEXT NOT NULL,
  updated_at_ms   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_item_turns_item ON bot_item_turns(bot_id, item_uid);
`

const initializedDbs = new WeakSet<object>()

function ensureSchema(db: OrchestrationDb): void {
  if (initializedDbs.has(db)) {
    return
  }
  db.db.exec(SCHEMA_SQL)
  initializedDbs.add(db)
}

function readObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function parseDeliveries(raw: unknown): StoredItemTurnDelivery[] {
  if (typeof raw !== 'string') {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const out: StoredItemTurnDelivery[] = []
  for (const entry of parsed) {
    const obj = readObject(entry)
    if (
      !obj ||
      typeof obj.deliveryKey !== 'string' ||
      typeof obj.operationId !== 'string' ||
      !Array.isArray(obj.messageIds) ||
      (obj.reason !== 'item-comment' && obj.reason !== 'worker-report') ||
      typeof obj.itemUid !== 'string' ||
      typeof obj.itemNumber !== 'number' ||
      typeof obj.itemTitle !== 'string'
    ) {
      continue
    }
    const messageIds = obj.messageIds.filter((id): id is string => typeof id === 'string')
    out.push({
      deliveryKey: obj.deliveryKey,
      operationId: obj.operationId,
      messageIds,
      reason: obj.reason,
      itemUid: obj.itemUid,
      itemNumber: obj.itemNumber,
      itemTitle: obj.itemTitle,
      admittedAt: typeof obj.admittedAt === 'number' ? obj.admittedAt : 0
    })
  }
  return out
}

function readRow(row: unknown): StoredItemTurnSession | null {
  const obj = readObject(row)
  if (
    !obj ||
    typeof obj.session_id !== 'string' ||
    typeof obj.bot_id !== 'string' ||
    typeof obj.item_uid !== 'string' ||
    typeof obj.item_number !== 'number' ||
    typeof obj.item_title !== 'string' ||
    typeof obj.home_session_id !== 'string'
  ) {
    return null
  }
  return {
    sessionId: obj.session_id,
    botId: obj.bot_id,
    itemUid: obj.item_uid,
    itemNumber: obj.item_number,
    itemTitle: obj.item_title,
    homeSessionId: obj.home_session_id,
    oweOwnerReply: obj.owe_owner_reply === 1,
    deliveries: parseDeliveries(obj.deliveries_json)
  }
}

export class BotItemTurnStore {
  constructor(private readonly getDb: () => OrchestrationDb | null) {}

  save(session: StoredItemTurnSession): void {
    const db = this.getDb()
    if (!db) {
      return
    }
    ensureSchema(db)
    db.db
      .prepare(
        `INSERT INTO bot_item_turns
           (session_id, bot_id, item_uid, item_number, item_title, home_session_id, owe_owner_reply, deliveries_json, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           item_number = excluded.item_number,
           item_title = excluded.item_title,
           home_session_id = excluded.home_session_id,
           owe_owner_reply = excluded.owe_owner_reply,
           deliveries_json = excluded.deliveries_json,
           updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        session.sessionId,
        session.botId,
        session.itemUid,
        session.itemNumber,
        session.itemTitle,
        session.homeSessionId,
        session.oweOwnerReply ? 1 : 0,
        JSON.stringify(session.deliveries),
        Date.now()
      )
  }

  getBySession(sessionId: string): StoredItemTurnSession | null {
    const db = this.getDb()
    if (!db) {
      return null
    }
    ensureSchema(db)
    return readRow(
      db.db.prepare('SELECT * FROM bot_item_turns WHERE session_id = ?').get(sessionId)
    )
  }

  getByItem(botId: string, itemUid: string): StoredItemTurnSession | null {
    const db = this.getDb()
    if (!db) {
      return null
    }
    ensureSchema(db)
    return readRow(
      db.db
        .prepare(
          'SELECT * FROM bot_item_turns WHERE bot_id = ? AND item_uid = ? ORDER BY updated_at_ms DESC LIMIT 1'
        )
        .get(botId, itemUid)
    )
  }

  delete(sessionId: string): void {
    const db = this.getDb()
    if (!db) {
      return
    }
    ensureSchema(db)
    db.db.prepare('DELETE FROM bot_item_turns WHERE session_id = ?').run(sessionId)
  }
}
