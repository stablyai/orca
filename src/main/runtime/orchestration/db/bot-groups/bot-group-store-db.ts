import {
  BotGroupLatestSchema,
  BotGroupSchema,
  LegacyBotGroupSchema,
  type LegacyBotGroup
} from '../../../../../shared/bots/bot-group-schema'
import type { BotGroup, BotGroupLatest } from '../../../../../shared/bots/bot-group'
import { withoutClearedRoster } from '../../../../bots/bot-group-store-tables'
import type { OrchestrationDbConnection } from '../orchestration-db'
import {
  appendBotGroupMessage,
  bindBotGroupWorker,
  findBotGroupMailLine,
  getBotGroupMessage,
  getBotGroupOperationMessage,
  getBotGroupPendingContext,
  getBotGroupRemoteAskMessage,
  getBotGroupWorkerOperation,
  listBotGroupIdsWithUnreadRoomMail,
  listBotGroupMessages,
  listBotGroupRemoteAnswerMessages,
  listBotGroupRoomMessages,
  listPendingBotGroupTurns,
  listUnreadBotGroupRoomMail,
  markBotGroupOperationsDelivered,
  retargetBotGroupMessage,
  runBotGroupTransaction,
  updateBotGroupMessage,
  type BotGroupMessagesDbMethods
} from './bot-group-messages-db'
import { bindBotGroupPeerMail, getBotGroupPeerMailOperation } from './bot-group-peer-mail-db'
import {
  deleteBotGroupReplyIntent,
  ensureBotGroupReplyIntents,
  listBotGroupReplyIntents,
  reserveBotGroupReplyIntent,
  storedBotGroupReplyOrder
} from './bot-group-reply-intents-db'
import { botGroupReplyDbMethods, ensureBotGroupReplyTables } from './bot-group-posted-replies-db'

export type { PendingGroupTurn, UnreadBotGroupRoomMailRow } from './bot-group-messages-db'
export type BotGroupLatestOrder = { post: number } | { after: number; reply: number; tie?: number }

const KEPT_FIELDS = [
  ['bot_groups', 'remoteMembers'],
  ['bot_group_messages', 'images'],
  ['bot_group_messages', 'remoteAsks'],
  ['bot_group_messages', 'mailFollowUp']
] as const

function keepFieldTrigger(table: string, field: string): string {
  const path = `'$.${field}'`
  const scope = field === 'mailFollowUp' ? "substr(NEW.id, 1, 5) = 'mail:' AND " : ''
  return `CREATE TRIGGER IF NOT EXISTS ${table}_keep_${field} AFTER UPDATE OF record ON ${table}
    WHEN ${scope}json_type(NEW.record, ${path}) IS NULL AND json_type(OLD.record, ${path}) IS NOT NULL
    BEGIN
      UPDATE ${table} SET record = json_set(record, ${path}, OLD.record -> ${path}) WHERE rowid = NEW.rowid;
    END;`
}

function indexRemoteAsks(conn: OrchestrationDbConnection): boolean {
  conn.db.exec('SAVEPOINT bot_group_remote_asks')
  try {
    const dropsRows = conn.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'bot_group_messages_drop_remote_asks'"
      )
      .get()
    if (!dropsRows) {
      conn.db
        .exec(`CREATE TRIGGER bot_group_messages_drop_remote_asks AFTER DELETE ON bot_group_messages
          BEGIN DELETE FROM bot_group_remote_asks WHERE message_id = OLD.id; END;
        DELETE FROM bot_group_remote_asks WHERE message_id NOT IN (SELECT id FROM bot_group_messages);`)
    }
    const scanned = conn.db
      .prepare('SELECT sequence FROM bot_group_remote_asks_scanned WHERE id = 1')
      .get()
    const indexStmt = conn.db.prepare(
      `WITH m AS (
          SELECT id, CASE WHEN json_valid(record) THEN record ELSE '{}' END AS record
          FROM bot_group_messages WHERE sequence > ?)
        INSERT OR IGNORE INTO bot_group_remote_asks(request_id, message_id)
        SELECT json_extract(m.record, ask.fullkey || '.requestId'), m.id
        FROM m, json_each(m.record, '$.remoteAsks') ask
        WHERE json_type(m.record, ask.fullkey || '.requestId') = 'text'`
    )
    indexStmt.run(Number(scanned?.sequence ?? 0))
    conn.db.exec(`INSERT OR REPLACE INTO bot_group_remote_asks_scanned(id, sequence)
        SELECT 1, coalesce(max(sequence), 0) FROM bot_group_messages;
      RELEASE bot_group_remote_asks;`)
    return true
  } catch (error) {
    conn.db.exec('ROLLBACK TO bot_group_remote_asks')
    conn.db.exec('RELEASE bot_group_remote_asks')
    console.warn('[bot-groups] could not index remote questions', error)
    return false
  }
}

export function ensureBotGroupTables(this: OrchestrationDbConnection): boolean {
  this.db.exec(`CREATE TABLE IF NOT EXISTS bot_groups (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_group_messages (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      group_id TEXT NOT NULL, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_group_operations (operation_id TEXT PRIMARY KEY, message_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_group_pending (operation_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, context TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_group_worker_operations (dispatch_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_worker_operation ON bot_group_worker_operations(operation_id);
    CREATE TABLE IF NOT EXISTS bot_group_peer_mail_operations (message_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_peer_mail_operation ON bot_group_peer_mail_operations(operation_id);
    CREATE INDEX IF NOT EXISTS bot_group_messages_room ON bot_group_messages(group_id, sequence);
    CREATE INDEX IF NOT EXISTS bot_group_messages_thread
      ON bot_group_messages(group_id, coalesce(json_extract(record, '$.threadId'), ''), sequence);
    CREATE TABLE IF NOT EXISTS bot_group_sidebar (group_id TEXT PRIMARY KEY, sidebar_order INTEGER, latest TEXT);
    CREATE TABLE IF NOT EXISTS bot_group_remote_asks (request_id TEXT PRIMARY KEY, message_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_remote_asks_message ON bot_group_remote_asks(message_id);
    CREATE TABLE IF NOT EXISTS bot_group_remote_asks_scanned (id INTEGER PRIMARY KEY CHECK (id = 1), sequence INTEGER NOT NULL);`)
  ensureBotGroupReplyIntents(this)
  ensureBotGroupReplyTables(this)
  for (const [table, field] of KEPT_FIELDS) {
    this.db.exec(keepFieldTrigger(table, field))
  }
  return indexRemoteAsks(this)
}

function readRecords(conn: OrchestrationDbConnection): unknown[] {
  // Why: one torn record must not cost every group its listing, migration or mail route.
  return conn.db
    .prepare('SELECT record FROM bot_groups WHERE json_valid(record) ORDER BY rowid')
    .all()
    .map((row) => JSON.parse(String(row.record)))
}

function isBotGroupSidebarRow(
  row: unknown
): row is { group_id: unknown; sidebar_order: unknown; latest: unknown } {
  return (
    typeof row === 'object' &&
    row !== null &&
    'group_id' in row &&
    'sidebar_order' in row &&
    'latest' in row
  )
}

export function listBotGroups(this: OrchestrationDbConnection): BotGroup[] {
  return readRecords(this).flatMap((record) => {
    const group = BotGroupSchema.safeParse(record).data
    return group ? [withoutClearedRoster(group)] : []
  })
}

export function listBotGroupListing(this: OrchestrationDbConnection): BotGroup[] {
  const rows = new Map<string, { sidebar_order: unknown; latest: unknown }>()
  for (const row of this.db
    .prepare(`SELECT group_id, sidebar_order,
      CASE WHEN json_valid(latest) THEN latest END AS latest FROM bot_group_sidebar`)
    .all()) {
    if (isBotGroupSidebarRow(row)) {
      rows.set(String(row.group_id), row)
    }
  }
  return listBotGroups.call(this).map((group) => {
    const row = rows.get(group.id)
    const latest = row?.latest
      ? BotGroupLatestSchema.safeParse(JSON.parse(String(row.latest)))
      : null
    return {
      ...group,
      ...(typeof row?.sidebar_order === 'number' ? { sidebarOrder: row.sidebar_order } : {}),
      ...(latest?.success ? { latest: latest.data } : {})
    }
  })
}

export function setBotGroupSidebarOrder(
  this: OrchestrationDbConnection,
  groupId: string,
  sidebarOrder: number
): void {
  this.db
    .prepare(
      'INSERT INTO bot_group_sidebar(group_id, sidebar_order) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET sidebar_order = excluded.sidebar_order'
    )
    .run(groupId, sidebarOrder)
}

export function setBotGroupLatest(
  this: OrchestrationDbConnection,
  groupId: string,
  latest: BotGroupLatest,
  order: BotGroupLatestOrder
): boolean {
  const text = latest.text.replace(/\s+/g, ' ').trim().slice(0, 500)
  const sequence = 'post' in order ? order.post : order.after
  const tie = 'post' in order ? -1 : order.reply
  const replyTie = 'post' in order ? undefined : order.tie
  // Why: json_extract throws on a damaged preview; treat it like a missing one so the next post replaces it.
  const result = this.db
    .prepare(
      `INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest
       WHERE latest IS NULL
         OR CASE WHEN json_valid(latest) THEN
           coalesce(json_extract(latest, '$.sequence'), -1) < json_extract(excluded.latest, '$.sequence')
           OR (coalesce(json_extract(latest, '$.sequence'), -1) = json_extract(excluded.latest, '$.sequence')
               AND (coalesce(json_extract(latest, '$.tie'), -1), coalesce(json_extract(latest, '$.replyTie'), 0))
                < (json_extract(excluded.latest, '$.tie'), coalesce(json_extract(excluded.latest, '$.replyTie'), 0)))
         ELSE 1 END`
    )
    .run(groupId, JSON.stringify({ ...latest, text, sequence, tie, replyTie }))
  return Number(result.changes) > 0
}

export function listLegacyBotGroups(this: OrchestrationDbConnection): LegacyBotGroup[] {
  return readRecords(this).flatMap((record) =>
    BotGroupSchema.safeParse(record).success
      ? []
      : (LegacyBotGroupSchema.safeParse(record).data ?? [])
  )
}

export function getBotGroup(this: OrchestrationDbConnection, id: string): BotGroup {
  const row = this.db.prepare('SELECT record FROM bot_groups WHERE id = ?').get(id)
  if (!row) {
    throw new Error('Group not found.')
  }
  return withoutClearedRoster(BotGroupSchema.parse(JSON.parse(String(row.record))))
}

export function botGroupExists(this: OrchestrationDbConnection, groupId: string): boolean {
  return this.db.prepare('SELECT 1 FROM bot_groups WHERE id = ?').get(groupId) !== undefined
}

export function putBotGroup(this: OrchestrationDbConnection, group: BotGroup): void {
  this.db
    .prepare(
      'INSERT INTO bot_groups(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record'
    )
    .run(group.id, JSON.stringify({ ...group, remoteMembers: group.remoteMembers ?? [] }))
}

export function deleteBotGroup(this: OrchestrationDbConnection, groupId: string): void {
  const ofGroup = 'SELECT id FROM bot_group_messages WHERE group_id = ?'
  const ops = `SELECT operation_id FROM bot_group_operations WHERE message_id IN (${ofGroup})`
  runBotGroupTransaction.call(this, () => {
    for (const statement of [
      `DELETE FROM bot_group_worker_operations WHERE operation_id IN (${ops})`,
      `DELETE FROM bot_group_peer_mail_operations WHERE operation_id IN (${ops})`,
      `DELETE FROM bot_group_operations WHERE message_id IN (${ofGroup})`,
      `DELETE FROM bot_group_remote_asks WHERE message_id IN (${ofGroup})`,
      'DELETE FROM bot_group_pending WHERE group_id = ?',
      'DELETE FROM bot_group_messages WHERE group_id = ?',
      'DELETE FROM bot_group_sidebar WHERE group_id = ?',
      'DELETE FROM bot_groups WHERE id = ?'
    ]) {
      this.db.prepare(statement).run(groupId)
    }
  })
}

export type BotGroupStoreDbMethods = BotGroupMessagesDbMethods & {
  ensureBotGroupTables: typeof ensureBotGroupTables
  listBotGroups: typeof listBotGroups
  listBotGroupListing: typeof listBotGroupListing
  setBotGroupSidebarOrder: typeof setBotGroupSidebarOrder
  setBotGroupLatest: typeof setBotGroupLatest
  storedBotGroupReplyOrder: typeof storedBotGroupReplyOrder
  reserveBotGroupReplyIntent: typeof reserveBotGroupReplyIntent
  listBotGroupReplyIntents: typeof listBotGroupReplyIntents
  deleteBotGroupReplyIntent: typeof deleteBotGroupReplyIntent
  listLegacyBotGroups: typeof listLegacyBotGroups
  getBotGroup: typeof getBotGroup
  botGroupExists: typeof botGroupExists
  putBotGroup: typeof putBotGroup
  runBotGroupTransaction: typeof runBotGroupTransaction
  deleteBotGroup: typeof deleteBotGroup
  bindBotGroupPeerMail: typeof bindBotGroupPeerMail
  getBotGroupPeerMailOperation: typeof getBotGroupPeerMailOperation
} & typeof botGroupReplyDbMethods

export function attachBotGroupStoreDb(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    ensureBotGroupTables,
    listBotGroups,
    listBotGroupListing,
    setBotGroupSidebarOrder,
    setBotGroupLatest,
    storedBotGroupReplyOrder,
    reserveBotGroupReplyIntent,
    listBotGroupReplyIntents,
    deleteBotGroupReplyIntent,
    ...botGroupReplyDbMethods,
    listLegacyBotGroups,
    getBotGroup,
    botGroupExists,
    putBotGroup,
    runBotGroupTransaction,
    deleteBotGroup,
    listBotGroupMessages,
    listBotGroupRoomMessages,
    getBotGroupMessage,
    getBotGroupRemoteAskMessage,
    getBotGroupOperationMessage,
    appendBotGroupMessage,
    updateBotGroupMessage,
    retargetBotGroupMessage,
    bindBotGroupWorker,
    getBotGroupWorkerOperation,
    bindBotGroupPeerMail,
    getBotGroupPeerMailOperation,
    listPendingBotGroupTurns,
    getBotGroupPendingContext,
    markBotGroupOperationsDelivered,
    findBotGroupMailLine,
    listBotGroupRemoteAnswerMessages,
    listUnreadBotGroupRoomMail,
    listBotGroupIdsWithUnreadRoomMail
  })
}
