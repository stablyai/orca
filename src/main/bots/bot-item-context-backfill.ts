import type SyncDatabase from '../sqlite/sync-database'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import {
  buildGroupSessionMap,
  type BotItemContextBindingState,
  type BotItemContextTabKind
} from '../../shared/bots/bot-item-context-bindings'

export { buildGroupSessionMap }

type MissingItemRow = {
  uid: string
  owner_bot_id: string
  chat_id: string
  status: string
  created_at: number
  updated_at: number
  closed_at: number | null
}

/** Idempotently inserts an `origin` binding for every existing item that lacks one. */
export function backfillOriginContextBindings(
  db: SyncDatabase,
  groupBySession: Readonly<Record<string, string>>,
  now = Date.now()
): number {
  const rows = db
    .prepare(
      `SELECT i.uid, i.owner_bot_id, i.chat_id, i.status, i.created_at, i.updated_at, i.closed_at
       FROM items i
       WHERE NOT EXISTS (
         SELECT 1 FROM item_context_bindings b
         WHERE b.item_uid = i.uid AND b.role = 'origin'
       )`
    )
    .all() as MissingItemRow[]
  if (rows.length === 0) {
    return 0
  }
  const insert = db.prepare(
    `INSERT OR IGNORE INTO item_context_bindings
       (item_uid, role, group_id, bot_id, session_id, tab_id, tab_kind, state, created_at, updated_at, closed_at)
     VALUES (?, 'origin', ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
  )
  let inserted = 0
  for (const row of rows) {
    const groupId = isBotGroupMemberSession(row.chat_id)
      ? (groupBySession[row.chat_id] ?? null)
      : null
    const tabKind: BotItemContextTabKind = groupId ? 'group_room' : 'chat'
    const isClosed = row.status === 'done' || row.status === 'canceled'
    const state: BotItemContextBindingState = isClosed ? 'closed' : 'active'
    const closedAt = isClosed ? (row.closed_at ?? now) : null
    const res = insert.run(
      row.uid,
      groupId,
      row.owner_bot_id,
      row.chat_id,
      tabKind,
      state,
      row.created_at,
      row.updated_at,
      closedAt
    )
    inserted += Number(res.changes ?? 0)
  }
  return inserted
}
