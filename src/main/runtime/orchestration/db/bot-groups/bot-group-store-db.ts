import type Database from '../../../../sqlite/sync-database'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  BotGroupLatestSchema,
  BotGroupSchema,
  LegacyBotGroupSchema,
  type LegacyBotGroup
} from '#shared/bots/groups/bot-group-schema'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotGroup, BotGroupLatest, BotGroupRemoteAsk } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeUtcTimestamp } from '../utc-timestamp'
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
import {
  BOT_GROUP_KEPT_FIELD_TRIGGERS,
  botGroupThreadDeletionStatements,
  MessageRecordSchema,
  messageSidebarPreview,
  parseStoredSidebarLatest,
  selectLatestSurvivingRoomPreview,
  shouldKeepStoredSidebarLatest,
  type StoredSidebarLatest
} from './bot-group-sidebar-preview'

export type { PendingGroupTurn } from './bot-group-messages-db'
export type {
  BotGroupRemoteHandOffIntent,
  UnreadBotGroupRoomMailRow
} from './bot-group-peer-mail-db'
export type BotGroupLatestOrder =
  | { post: number }
  | { after: number; reply: number; tie?: number }
  /** An answer from mail, by its reply order: after the group's newest line now, unless a line said later stands. */
  | { mail: number }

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
    CREATE TABLE IF NOT EXISTS bot_group_room_latest (
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, latest TEXT NOT NULL,
      PRIMARY KEY (group_id, thread_id));
    CREATE TRIGGER IF NOT EXISTS bot_groups_drop_room_latest AFTER DELETE ON bot_groups
      BEGIN DELETE FROM bot_group_room_latest WHERE group_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS bot_group_remote_asks (request_id TEXT PRIMARY KEY, message_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_remote_asks_message ON bot_group_remote_asks(message_id);
    CREATE TABLE IF NOT EXISTS bot_group_remote_asks_scanned (id INTEGER PRIMARY KEY CHECK (id = 1), sequence INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_group_remote_handoffs (
      mail_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, message_id TEXT NOT NULL, request_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_remote_handoffs_group ON bot_group_remote_handoffs(group_id);
    CREATE TRIGGER IF NOT EXISTS bot_groups_drop_remote_handoffs AFTER DELETE ON bot_groups
      BEGIN DELETE FROM bot_group_remote_handoffs WHERE group_id = OLD.id; END;`)
  ensureBotGroupReplyTables(db)
  ensureBotGroupReplyIntents(db)
  for (const trigger of BOT_GROUP_KEPT_FIELD_TRIGGERS) {
    db.exec(trigger)
  }
  return indexRemoteAsks(db)
}

export class UnreadableBotGroupError extends Error {}

export type DeletedBotGroupThreadRecords = {
  deletedOperationIds: string[]
  deletedRemoteAskIds: string[]
}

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

  setBotGroupLatest(
    groupId: string,
    latest: BotGroupLatest,
    order: BotGroupLatestOrder,
    threadId?: string
  ): boolean {
    const text = sliceAtCodeUnitLimit(latest.text.replace(/\s+/g, ' ').trim(), 500)
    const mail = 'mail' in order
    const sequence = mail ? 0 : 'post' in order ? order.post : order.after
    const tie = mail ? order.mail : 'post' in order ? -1 : order.reply
    const replyTie = 'after' in order ? order.tie : undefined
    if (tie > MAX_REPLY_ORDER || (replyTie !== undefined && replyTie > MAX_REPLY_ORDER)) {
      throw new RangeError('Invalid group reply order.')
    }
    const payload = JSON.stringify({
      ...latest,
      text,
      sequence,
      tie,
      replyTie,
      ...(threadId !== undefined ? { threadId } : {})
    })
    const now = Date.now()
    const orderGuard = `WHERE CASE WHEN ${validLatestOrder} THEN
         (json_extract(latest, '$.sequence'), json_extract(latest, '$.tie'), coalesce(json_extract(latest, '$.replyTie'), 0))
         < (json_extract(excluded.latest, '$.sequence'), json_extract(excluded.latest, '$.tie'), coalesce(json_extract(excluded.latest, '$.replyTie'), 0))
         -- Mail times have whole seconds; a time in the future is from before the clock was set back.
         AND (NOT ?3 OR json_extract(latest, '$.at') > ?4 OR
           json_extract(excluded.latest, '$.at') / 1000 >= json_extract(latest, '$.at') / 1000)
       ELSE 1 END`
    const mailValue = `iif(?3, json_set(?2, '$.sequence',
         (SELECT coalesce(max(sequence), 0) FROM bot_group_messages WHERE group_id = ?1)), ?2)`
    if (threadId !== undefined) {
      this.db
        .prepare(
          `INSERT INTO bot_group_room_latest(group_id, thread_id, latest) VALUES (?1, ?5, ${mailValue})
         ON CONFLICT(group_id, thread_id) DO UPDATE SET latest = excluded.latest
         ${orderGuard}`
        )
        .run(groupId, payload, mail ? 1 : 0, now, threadId)
    }
    const result = this.db
      .prepare(
        `INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?1, ${mailValue})
       ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest
       ${orderGuard}`
      )
      .run(groupId, payload, mail ? 1 : 0, now)
    return Number(result.changes) > 0
  }

  listLegacyBotGroups(): LegacyBotGroup[] {
    return readRecords(this.db).filter((group) => 'anchorSessionId' in group)
  }

  readBotGroupRecord(id: string): BotGroup | 'missing' | 'unreadable' {
    const row = this.db.prepare('SELECT record FROM bot_groups WHERE id = ?').get(id)
    if (!row) {
      return 'missing'
    }
    const group = BotGroupSchema.safeParse(parseRecord(row.record)).data
    return group && group.id === id ? withoutClearedRoster(group) : 'unreadable'
  }

  getBotGroup(id: string): BotGroup {
    const group = this.readBotGroupRecord(id)
    if (group === 'missing') {
      throw new Error('Group not found.')
    }
    if (group === 'unreadable') {
      throw new UnreadableBotGroupError('Could not verify the group record.')
    }
    return group
  }

  botGroupExists(groupId: string): boolean {
    return this.db.prepare('SELECT 1 FROM bot_groups WHERE id = ?').get(groupId) !== undefined
  }

  putBotGroup(group: BotGroup | LegacyBotGroup): void {
    this.db
      .prepare(
        'INSERT INTO bot_groups(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record'
      )
      .run(group.id, JSON.stringify({ ...group, remoteMembers: group.remoteMembers ?? [] }))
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
        'DELETE FROM bot_group_remote_handoffs WHERE group_id = ?',
        'DELETE FROM bot_group_pending WHERE group_id = ?',
        'DELETE FROM bot_group_messages WHERE group_id = ?',
        'DELETE FROM bot_group_room_latest WHERE group_id = ?',
        'DELETE FROM bot_group_sidebar WHERE group_id = ?',
        'DELETE FROM bot_groups WHERE id = ?'
      ]) {
        this.db.prepare(statement).run(groupId)
      }
    })
  }

  hasActiveDispatchForSessions(sessionIds: readonly string[]): boolean {
    try {
      const check = this.db.prepare(
        `SELECT 1 FROM dispatch_contexts
         WHERE assignee_orca_session_id = ? AND status IN ('pending', 'dispatched') LIMIT 1`
      )
      return sessionIds.some((sessionId) => {
        const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
        return check.get(root) !== undefined
      })
    } catch {
      return false
    }
  }

  /** Atomically removes one thread from `bot_groups`, clears its thread-scoped rows, and refreshes `bot_group_sidebar.latest`. */
  deleteBotGroupThread(nextGroup: BotGroup, threadId: string): DeletedBotGroupThreadRecords {
    if (!threadId || threadId === nextGroup.id) {
      throw new Error('Cannot delete the main group room.')
    }
    const ofThread =
      "SELECT id FROM bot_group_messages WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?"
    const ops = `SELECT operation_id FROM bot_group_operations WHERE message_id IN (${ofThread})`
    let deletedOperationIds: string[] = []
    let deletedRemoteAskIds: string[] = []
    runBotGroupTransaction(this.db, () => {
      deletedOperationIds = this.db
        .prepare(ops)
        .all(nextGroup.id, threadId)
        .map((row) => String(row.operation_id))
      deletedRemoteAskIds = this.db
        .prepare(`SELECT request_id FROM bot_group_remote_asks WHERE message_id IN (${ofThread})`)
        .all(nextGroup.id, threadId)
        .map((row) => String(row.request_id))
      for (const [sql, params] of botGroupThreadDeletionStatements(
        nextGroup.id,
        threadId,
        ofThread,
        ops
      )) {
        this.db.prepare(sql).run(...params)
      }
      const deletedMessages = Number(
        this.db
          .prepare(
            `DELETE FROM bot_group_messages WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?`
          )
          .run(nextGroup.id, threadId).changes
      )
      this.putBotGroup(nextGroup)
      this.refreshBotGroupSidebarLatest(nextGroup, threadId, deletedMessages)
    })
    return { deletedOperationIds, deletedRemoteAskIds }
  }

  private refreshBotGroupSidebarLatest(
    nextGroup: BotGroup,
    deletedThreadId: string,
    deletedMessages: number
  ): void {
    const existing = this.db
      .prepare('SELECT latest FROM bot_group_sidebar WHERE group_id = ?')
      .get(nextGroup.id)
    if (shouldKeepStoredSidebarLatest(existing?.latest, deletedThreadId, deletedMessages)) {
      return
    }
    const latest = this.findLatestRemainingPreview(nextGroup)
    this.db
      .prepare(
        latest
          ? 'INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest'
          : 'UPDATE bot_group_sidebar SET latest = NULL WHERE group_id = ?'
      )
      .run(...(latest ? [nextGroup.id, JSON.stringify(latest)] : [nextGroup.id]))
  }

  private lookupRemoteAnswerReceivedAt(groupId: string, ask: BotGroupRemoteAsk): number | null {
    const hasPeerMail = this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'peer_mail_conversations'"
      )
      .get()
    if (!hasPeerMail) {
      return null
    }
    const address = botGroupRoomMailAddress(groupId)
    const row = this.db
      .prepare(
        `SELECT m.created_at FROM messages m
         JOIN peer_mail_messages p ON p.message_id = m.id
         JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
         WHERE c.role = 'home' AND c.local_party = ? AND c.environment_id = ?
           AND m.to_handle = ? AND m.thread_id = ?
         ORDER BY m.sequence DESC LIMIT 1`
      )
      .get(address, ask.environmentId, address, ask.requestId)
    if (typeof row?.created_at !== 'string') {
      return null
    }
    const parsed = Date.parse(exposeUtcTimestamp(row.created_at) ?? '') || 0
    return parsed > 0 ? Math.min(parsed, Date.now()) : null
  }

  private findLatestRoomPreview(groupId: string, threadId: string): StoredSidebarLatest | null {
    const stmt = this.db.prepare(
      `SELECT sequence, record FROM bot_group_messages
       WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ? AND sequence < ?
       ORDER BY sequence DESC LIMIT 40`
    )
    const remoteAt = (ask: BotGroupRemoteAsk) => this.lookupRemoteAnswerReceivedAt(groupId, ask)
    let before = Number.MAX_SAFE_INTEGER
    for (;;) {
      const rows = stmt.all(groupId, threadId, before)
      if (rows.length === 0) {
        return null
      }
      for (const row of rows) {
        const parsed = MessageRecordSchema.safeParse(parseRecord(row.record))
        if (!parsed.success) {
          continue
        }
        const preview = messageSidebarPreview(parsed.data, remoteAt)
        if (preview) {
          return { ...preview, sequence: Number(row.sequence), threadId }
        }
      }
      before = Number(rows.at(-1)?.sequence ?? 0)
      if (rows.length < 40 || before <= 0) {
        return null
      }
    }
  }

  private findLatestRemainingPreview(nextGroup: BotGroup): StoredSidebarLatest | null {
    const recordedRows = this.db
      .prepare('SELECT thread_id, latest FROM bot_group_room_latest WHERE group_id = ?')
      .all(nextGroup.id)
    const recordedByRoom = new Map<string, StoredSidebarLatest>()
    for (const row of recordedRows) {
      const parsed = parseStoredSidebarLatest(row.latest)
      if (parsed) {
        recordedByRoom.set(String(row.thread_id), parsed)
      }
    }
    const rooms = ['', ...(nextGroup.threads ?? []).map((thread) => thread.id)]
    return selectLatestSurvivingRoomPreview(rooms, recordedByRoom, (roomThreadId) =>
      this.findLatestRoomPreview(nextGroup.id, roomThreadId)
    )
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

  /** Marks unread room mail for a deleted thread's remote asks as read so it never lingers. */
  retireDeletedBotGroupThreadMail(
    orchestration: OrchestrationDb,
    groupId: string,
    requestIds: readonly string[]
  ): void {
    if (requestIds.length === 0 || !hasBotGroupTable(this.db)) {
      return
    }
    const asked = new Set(requestIds)
    const rows = this.mail
      .listUnreadBotGroupRoomMail(botGroupRoomMailAddress(groupId))
      .filter((row) => row.thread_id !== null && asked.has(row.thread_id))
    if (rows.length > 0) {
      orchestration.inbox.markAsRead(
        rows.map((row) => row.id),
        { kind: 'orca' }
      )
    }
  }

  runBotGroupTransaction(work: () => void): void {
    runBotGroupTransaction(this.db, work)
  }
}
