import type Database from '../../../../sqlite/sync-database'
import {
  BotGroupLatestSchema,
  BotGroupSchema,
  LegacyBotGroupSchema,
  type LegacyBotGroup
} from '../../../../../shared/bots/groups/bot-group-schema'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import type { BotGroup, BotGroupLatest } from '../../../../../shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '../../../../../shared/bots/groups/bot-group-room-mail'
import type { OrchestrationDb } from '../orchestration-db'
import { withoutClearedRoster } from '../../../../bots/groups/bot-group-store-tables'
import { BotGroupMessageStore, runBotGroupTransaction } from './bot-group-messages-db'
import { parseRecord, readRecords } from './bot-group-records-db'
import { BotGroupMailStore, botGroupStorageState, hasBotGroupTable } from './bot-group-peer-mail-db'
import {
  BotGroupReplyIntentStore,
  ensureBotGroupReplyIntents,
  MAX_REPLY_ORDER,
  validLatestOrder
} from './bot-group-reply-intents-db'
import { BotGroupReplyStore, ensureBotGroupReplyTables } from './bot-group-posted-replies-db'

export type { PendingGroupTurn } from './bot-group-messages-db'
export type { UnreadBotGroupRoomMailRow } from './bot-group-peer-mail-db'
export type BotGroupLatestOrder = { post: number } | { after: number; reply: number; tie?: number }

const KEPT_FIELDS = [
  ['bot_groups', 'remoteMembers'],
  ['bot_group_messages', 'images'],
  ['bot_group_messages', 'smartRequestFingerprint'],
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

function indexRemoteAsks(db: Database.Database): boolean {
  db.exec('SAVEPOINT bot_group_remote_asks')
  try {
    const dropsRows = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'bot_group_messages_drop_remote_asks'"
      )
      .get()
    if (!dropsRows) {
      db.exec(`CREATE TRIGGER bot_group_messages_drop_remote_asks AFTER DELETE ON bot_group_messages
          BEGIN DELETE FROM bot_group_remote_asks WHERE message_id = OLD.id; END;
        DELETE FROM bot_group_remote_asks WHERE message_id NOT IN (SELECT id FROM bot_group_messages);`)
    }
    const scanned = db
      .prepare('SELECT sequence FROM bot_group_remote_asks_scanned WHERE id = 1')
      .get()
    const indexStmt = db.prepare(
      `WITH m AS (
          SELECT id, CASE WHEN json_valid(record) THEN record ELSE '{}' END AS record
          FROM bot_group_messages WHERE sequence > ?)
        INSERT OR IGNORE INTO bot_group_remote_asks(request_id, message_id)
        SELECT json_extract(m.record, ask.fullkey || '.requestId'), m.id
        FROM m, json_each(m.record, '$.remoteAsks') ask
        WHERE json_type(m.record, ask.fullkey || '.requestId') = 'text'`
    )
    indexStmt.run(Number(scanned?.sequence ?? 0))
    db.exec(`INSERT OR REPLACE INTO bot_group_remote_asks_scanned(id, sequence)
        SELECT 1, coalesce(max(sequence), 0) FROM bot_group_messages;
      RELEASE bot_group_remote_asks;`)
    return true
  } catch (error) {
    db.exec('ROLLBACK TO bot_group_remote_asks')
    db.exec('RELEASE bot_group_remote_asks')
    console.warn('[bot-groups] could not index remote questions', error)
    return false
  }
}

function ensureBotGroupTables(db: Database.Database): boolean {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_groups (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS bot_groups_keep_jev AFTER UPDATE OF record ON bot_groups
      WHEN json_extract(NEW.record, '$.replyMode.kind') = 'mentions'
        AND json_type(NEW.record, '$.sealedJevKey') IS NULL
        AND json_type(OLD.record, '$.replyMode.smart') = 'object'
        AND json_type(OLD.record, '$.sealedJevKey') = 'text'
      BEGIN
        UPDATE bot_groups SET record = json_set(record, '$.sealedJevKey', OLD.record -> '$.sealedJevKey')
          WHERE id = NEW.id;
      END;
    CREATE TRIGGER IF NOT EXISTS bot_groups_keep_smart AFTER UPDATE OF record ON bot_groups
      WHEN json_extract(NEW.record, '$.replyMode.kind') = 'mentions'
        AND json_type(NEW.record, '$.replyMode.smart') IS NULL
        AND json_type(OLD.record, '$.replyMode.smart') = 'object'
      BEGIN
        UPDATE bot_groups SET record = json_set(record, '$.replyMode.smart', OLD.record -> '$.replyMode.smart')
          WHERE id = NEW.id;
      END;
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
  ensureBotGroupReplyTables(db)
  ensureBotGroupReplyIntents(db)
  for (const [table, field] of KEPT_FIELDS) {
    db.exec(keepFieldTrigger(table, field))
  }
  return indexRemoteAsks(db)
}

export class UnreadableBotGroupError extends Error {}

export class BotGroupRecordStore {
  constructor(private readonly db: Database.Database) {}

  readBotGroupsIncludingLegacy(): (BotGroup | LegacyBotGroup)[] {
    return readRecords(this.db, true)
  }

  listBotGroups(strict = false, possibleSessionId?: string): BotGroup[] {
    return readRecords(this.db, strict, possibleSessionId).flatMap((group) =>
      'folderWorkspaceId' in group ? [withoutClearedRoster(group)] : []
    )
  }

  listBotGroupListing(): BotGroup[] {
    const rows = this.db
      .prepare('SELECT group_id, sidebar_order, latest FROM bot_group_sidebar')
      .all()
    const sidebar = new Map(rows.map((row) => [row.group_id, row]))
    return this.listBotGroups().map((group) => {
      const row = sidebar.get(group.id)
      const latest = row?.latest
        ? BotGroupLatestSchema.safeParse(parseRecord(row.latest)).data
        : null
      return {
        ...group,
        ...(typeof row?.sidebar_order === 'number' ? { sidebarOrder: row.sidebar_order } : {}),
        ...(latest ? { latest } : {})
      }
    })
  }

  setBotGroupSidebarOrder(groupId: string, sidebarOrder: number): void {
    this.db
      .prepare(
        'INSERT INTO bot_group_sidebar(group_id, sidebar_order) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET sidebar_order = excluded.sidebar_order'
      )
      .run(groupId, sidebarOrder)
  }

  setBotGroupLatest(groupId: string, latest: BotGroupLatest, order: BotGroupLatestOrder): boolean {
    const text = sliceAtCodeUnitLimit(latest.text.replace(/\s+/g, ' ').trim(), 500)
    const sequence = 'post' in order ? order.post : order.after
    const tie = 'post' in order ? -1 : order.reply
    const replyTie = 'post' in order ? undefined : order.tie
    if (tie > MAX_REPLY_ORDER || (replyTie !== undefined && replyTie > MAX_REPLY_ORDER)) {
      throw new RangeError('Invalid group reply order.')
    }
    const result = this.db
      .prepare(
        `INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest
       WHERE CASE WHEN ${validLatestOrder} THEN
         (json_extract(latest, '$.sequence'), json_extract(latest, '$.tie'), coalesce(json_extract(latest, '$.replyTie'), 0))
         < (json_extract(excluded.latest, '$.sequence'), json_extract(excluded.latest, '$.tie'), coalesce(json_extract(excluded.latest, '$.replyTie'), 0))
       ELSE 1 END`
      )
      .run(groupId, JSON.stringify({ ...latest, text, sequence, tie, replyTie }))
    return Number(result.changes) > 0
  }

  listLegacyBotGroups(): LegacyBotGroup[] {
    return readRecords(this.db).filter((group) => 'anchorSessionId' in group)
  }

  private readStoredGroup(
    id: string
  ): { group: BotGroup; sealedKey: string | null } | 'missing' | 'unreadable' {
    const row = this.db.prepare('SELECT record FROM bot_groups WHERE id = ?').get(id)
    if (!row) {
      return 'missing'
    }
    const raw = parseRecord(row.record)
    // The ciphertext is storage-only. Only schema-validated groups can leave the store.
    const group = BotGroupSchema.safeParse(raw).data
    if (!group || group.id !== id) {
      return 'unreadable'
    }
    const sealedKey =
      raw &&
      typeof raw === 'object' &&
      'sealedJevKey' in raw &&
      typeof raw.sealedJevKey === 'string'
        ? raw.sealedJevKey
        : null
    return { group: withoutClearedRoster(group), sealedKey }
  }

  readBotGroupRecord(id: string): BotGroup | 'missing' | 'unreadable' {
    const stored = this.readStoredGroup(id)
    return typeof stored === 'string' ? stored : stored.group
  }

  getBotGroup(id: string): BotGroup {
    return this.getSmartReplyRecord(id).group
  }

  getSmartReplyRecord(id: string): { group: BotGroup; sealedKey: string | null } {
    const stored = this.readStoredGroup(id)
    if (stored === 'missing') {
      throw new Error('Group not found.')
    }
    if (stored === 'unreadable') {
      throw new UnreadableBotGroupError('Could not verify the group record.')
    }
    return stored
  }

  botGroupExists(groupId: string): boolean {
    return this.db.prepare('SELECT 1 FROM bot_groups WHERE id = ?').get(groupId) !== undefined
  }

  putBotGroup(group: BotGroup | LegacyBotGroup, sealedKey?: string | null): void {
    // An omitted key preserves it on unrelated edits. Explicit null clears it atomically.
    const sealedJevKey =
      group.replyMode.kind === 'mentions' && group.replyMode.smart ? sealedKey : null
    // Old hosts omit smart on rename. Only an explicit null means turn it off.
    const replyMode =
      group.replyMode.kind === 'mentions' && !group.replyMode.smart
        ? { kind: 'mentions', smart: null }
        : group.replyMode
    this.db
      .prepare(
        'INSERT INTO bot_groups(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record'
      )
      .run(
        group.id,
        JSON.stringify({
          ...group,
          replyMode,
          sealedJevKey,
          remoteMembers: group.remoteMembers ?? []
        })
      )
  }

  deleteBotGroup(groupId: string): void {
    const ofGroup = 'SELECT id FROM bot_group_messages WHERE group_id = ?'
    const ops = `SELECT operation_id FROM bot_group_operations WHERE message_id IN (${ofGroup})`
    runBotGroupTransaction(this.db, () => {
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

  // A damaged revision or roster does not obscure an otherwise verifiable home.
  botGroupOwnsFolder(folderId: string): boolean {
    const home = BotGroupSchema.pick({ folderWorkspaceId: true })
    const ownership = LegacyBotGroupSchema.pick({ id: true, anchorSessionId: true })
      .partial({ anchorSessionId: true })
      .extend({
        folderWorkspaceId: home.shape.folderWorkspaceId.optional(),
        reservedHome: home.optional()
      })
    const rows = this.db.prepare('SELECT id, record FROM bot_groups').all()
    return rows.some((row) => {
      const room = ownership.safeParse(parseRecord(row.record)).data
      if (!room || room.id !== row.id || (!room.folderWorkspaceId && !room.anchorSessionId)) {
        throw new Error('Could not verify all group home folders.')
      }
      return (
        room.folderWorkspaceId === folderId || room.reservedHome?.folderWorkspaceId === folderId
      )
    })
  }
}

/** Every group store over one connection; `BotGroupStore` also opens one without an orchestration database. */
export class BotGroupDb {
  readonly records: BotGroupRecordStore
  readonly messages: BotGroupMessageStore
  readonly replies: BotGroupReplyStore
  readonly replyIntents: BotGroupReplyIntentStore
  readonly mail: BotGroupMailStore

  constructor(private readonly db: Database.Database) {
    this.records = new BotGroupRecordStore(db)
    this.messages = new BotGroupMessageStore(db)
    this.replies = new BotGroupReplyStore(db)
    this.replyIntents = new BotGroupReplyIntentStore(db)
    this.mail = new BotGroupMailStore(db)
  }

  ensureBotGroupTables(): boolean {
    return ensureBotGroupTables(this.db)
  }

  botGroupStorageState(): 'absent' | 'empty' | 'populated' {
    return botGroupStorageState(this.db)
  }

  /** Without a room there is no post left to receive a late answer. */
  retireDeletedBotGroupMail(orchestration: OrchestrationDb, groupId: string): boolean {
    if (!hasBotGroupTable(this.db) || this.records.botGroupExists(groupId)) {
      return false
    }
    const rows = this.mail.listUnreadBotGroupRoomMail(botGroupRoomMailAddress(groupId))
    orchestration.inbox.markAsRead(
      rows.map((row) => row.id),
      { kind: 'orca' }
    )
    return true
  }

  runBotGroupTransaction(work: () => void): void {
    runBotGroupTransaction(this.db, work)
  }
}
