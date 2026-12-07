import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteMigration } from '../sqlite/sqlite-schema-write-floor'
import type {
  BotItemContextBindingFilter,
  BotItemContextBindingInput,
  BotItemContextBindingRecord,
  BotItemContextBindingRole,
  BotItemContextBindingState,
  BotItemContextTabKind
} from '../../shared/bots/bot-item-context-bindings'

/** Step 9 (CCO-62): independent four-level context bindings table. Additive table ignored by
 *  older builds (idempotent backfill covers rows written by older builds), so write floor stays 5. */
export const BOT_ITEM_CONTEXT_BINDINGS_STEP: SqliteMigration = {
  raisesWriteFloor: false,
  sql: `
  CREATE TABLE IF NOT EXISTS item_context_bindings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_uid TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('origin','execution','current')),
    group_id TEXT,
    bot_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    tab_id TEXT,
    tab_key TEXT GENERATED ALWAYS AS (COALESCE(tab_id, '')) STORED,
    tab_kind TEXT NOT NULL DEFAULT 'unknown',
    state TEXT NOT NULL CHECK(state IN ('active','detached','closed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    detached_at INTEGER,
    closed_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_item_context_bindings_key
    ON item_context_bindings(item_uid, role, session_id, tab_key);
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_item_state
    ON item_context_bindings(item_uid, state);
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_tab_state
    ON item_context_bindings(tab_id, state) WHERE tab_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_session_state
    ON item_context_bindings(session_id, state);
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_group_state
    ON item_context_bindings(group_id, state) WHERE group_id IS NOT NULL;
  `
}

type RawBindingRow = {
  id: number
  item_uid: string
  role: string
  group_id: string | null
  bot_id: string
  session_id: string
  tab_id: string | null
  tab_kind: string
  state: string
  created_at: number
  updated_at: number
  detached_at: number | null
  closed_at: number | null
}

function bindingRecordOf(row: RawBindingRow): BotItemContextBindingRecord {
  return {
    id: Number(row.id),
    itemUid: row.item_uid,
    role: row.role as BotItemContextBindingRole,
    groupId: row.group_id,
    botId: row.bot_id,
    sessionId: row.session_id,
    tabId: row.tab_id,
    tabKind: row.tab_kind as BotItemContextTabKind,
    state: row.state as BotItemContextBindingState,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    detachedAt: row.detached_at === null ? null : Number(row.detached_at),
    closedAt: row.closed_at === null ? null : Number(row.closed_at)
  }
}

function buildFilterWhere(
  filter: BotItemContextBindingFilter,
  alias = ''
): { clause: string; params: string[] } | null {
  const prefix = alias ? `${alias}.` : ''
  const clauses: string[] = []
  const params: string[] = []
  if (filter.itemUid !== undefined) {
    clauses.push(`${prefix}item_uid = ?`)
    params.push(filter.itemUid)
  }
  if (filter.tabId !== undefined) {
    clauses.push(`${prefix}tab_id = ?`)
    params.push(filter.tabId)
  }
  if (filter.sessionId !== undefined) {
    clauses.push(`${prefix}session_id = ?`)
    params.push(filter.sessionId)
  }
  if (filter.groupId !== undefined) {
    clauses.push(`${prefix}group_id = ?`)
    params.push(filter.groupId)
  }
  if (clauses.length === 0) {
    return null
  }
  return { clause: clauses.join(' AND '), params }
}

export function upsertItemContextBinding(
  db: SyncDatabase,
  input: BotItemContextBindingInput,
  now = Date.now()
): BotItemContextBindingRecord {
  const groupId = input.groupId ?? null
  const tabId = input.tabId ?? null
  const tabKind: BotItemContextTabKind = input.tabKind ?? 'unknown'
  const row = db
    .prepare(
      `INSERT INTO item_context_bindings
         (item_uid, role, group_id, bot_id, session_id, tab_id, tab_kind, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
       ON CONFLICT(item_uid, role, session_id, tab_key) DO UPDATE SET
         group_id = COALESCE(excluded.group_id, item_context_bindings.group_id),
         bot_id = excluded.bot_id,
         tab_kind = CASE
           WHEN excluded.tab_kind != 'unknown' THEN excluded.tab_kind
           ELSE item_context_bindings.tab_kind
         END,
         state = 'active',
         updated_at = excluded.updated_at,
         detached_at = NULL,
         closed_at = NULL
       RETURNING id, item_uid, role, group_id, bot_id, session_id, tab_id, tab_kind, state,
         created_at, updated_at, detached_at, closed_at`
    )
    .get(input.itemUid, input.role, groupId, input.botId, input.sessionId, tabId, tabKind, now, now)
  return bindingRecordOf(row as RawBindingRow)
}

export type BotItemExecutionBinding = {
  groupId?: string | null
  sessionId: string
  tabId?: string | null
  tabKind?: BotItemContextTabKind
}

export function recordWorkerExecutionBinding(
  db: SyncDatabase,
  itemUid: string,
  botId: string,
  execution: BotItemExecutionBinding | undefined,
  now: number
): void {
  if (!execution?.sessionId) {
    return
  }
  upsertItemContextBinding(
    db,
    {
      itemUid,
      role: 'execution',
      groupId: execution.groupId ?? null,
      botId,
      sessionId: execution.sessionId,
      tabId: execution.tabId ?? null,
      tabKind: execution.tabKind ?? 'worker'
    },
    now
  )
}

export function switchCurrentItemContextBinding(
  db: SyncDatabase,
  input: Omit<BotItemContextBindingInput, 'role'>,
  now = Date.now()
): BotItemContextBindingRecord {
  db.prepare(
    `UPDATE item_context_bindings
     SET state = 'detached', detached_at = ?, updated_at = ?
     WHERE item_uid = ? AND role = 'current' AND state = 'active'`
  ).run(now, now, input.itemUid)
  return upsertItemContextBinding(db, { ...input, role: 'current' }, now)
}

export function detachItemContextBindings(
  db: SyncDatabase,
  filter: Pick<BotItemContextBindingFilter, 'tabId' | 'sessionId' | 'groupId'>,
  now = Date.now()
): number {
  const where = buildFilterWhere(filter)
  if (!where) {
    return 0
  }
  const result = db
    .prepare(
      `UPDATE item_context_bindings
       SET state = 'detached', detached_at = ?, updated_at = ?
       WHERE state = 'active' AND ${where.clause}`
    )
    .run(now, now, ...where.params)
  return Number(result.changes ?? 0)
}

export function rebindItemContextBindings(
  db: SyncDatabase,
  filter: Pick<BotItemContextBindingFilter, 'tabId' | 'sessionId'>,
  now = Date.now()
): number {
  const where = buildFilterWhere(filter, 'item_context_bindings')
  if (!where) {
    return 0
  }
  const result = db
    .prepare(
      `UPDATE item_context_bindings
       SET state = 'active', detached_at = NULL, updated_at = ?
       WHERE state = 'detached'
         AND ${where.clause}
         AND EXISTS (
           SELECT 1 FROM items
           WHERE items.uid = item_context_bindings.item_uid
             AND items.status NOT IN ('done', 'canceled')
         )`
    )
    .run(now, ...where.params)
  return Number(result.changes ?? 0)
}

export function closeItemContextBindings(
  db: SyncDatabase,
  itemUid: string,
  now = Date.now()
): number {
  const result = db
    .prepare(
      `UPDATE item_context_bindings
       SET state = 'closed', closed_at = ?, updated_at = ?
       WHERE item_uid = ? AND state != 'closed'`
    )
    .run(now, now, itemUid)
  return Number(result.changes ?? 0)
}

export function listItemContextBindings(
  db: SyncDatabase,
  filter: BotItemContextBindingFilter & { state?: BotItemContextBindingState } = {}
): BotItemContextBindingRecord[] {
  const where = buildFilterWhere(filter)
  const clauses: string[] = where ? [where.clause] : []
  const params: string[] = where ? [...where.params] : []
  if (filter.state !== undefined) {
    clauses.push('state = ?')
    params.push(filter.state)
  }
  const sql =
    clauses.length > 0
      ? `SELECT id, item_uid, role, group_id, bot_id, session_id, tab_id, tab_kind, state,
           created_at, updated_at, detached_at, closed_at
         FROM item_context_bindings WHERE ${clauses.join(' AND ')} ORDER BY id ASC`
      : `SELECT id, item_uid, role, group_id, bot_id, session_id, tab_id, tab_kind, state,
           created_at, updated_at, detached_at, closed_at
         FROM item_context_bindings ORDER BY id ASC`
  const rows = db.prepare(sql).all(...params) as RawBindingRow[]
  return rows.map(bindingRecordOf)
}
