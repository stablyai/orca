import type Database from '../../../../sqlite/sync-database'
import {
  BotGroupLatestSchema,
  BotGroupMessageSchema,
  BotGroupSchema,
  LegacyBotGroupSchema,
  type BotGroupMessage,
  type LegacyBotGroup
} from '#shared/bots/groups/bot-group-schema'
import { isQuietBotResult, quietBotResultText } from '#shared/bot-quiet-result'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotGroup, BotGroupLatest } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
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
export type {
  BotGroupRemoteHandOffIntent,
  UnreadBotGroupRoomMailRow
} from './bot-group-peer-mail-db'
export type BotGroupLatestOrder =
  | { post: number }
  | { after: number; reply: number; tie?: number }
  /** An answer from mail, by its reply order: after the group's newest line now, unless a line said later stands. */
  | { mail: number }

const KEPT_FIELDS = [
  ['bot_groups', 'remoteMembers'],
  ['bot_group_messages', 'images'],
  ['bot_group_messages', 'remoteAsks'],
  ['bot_group_messages', 'mailFollowUp'],
  ['bot_group_messages', 'serves'],
  ['bot_group_messages', 'answersPerson']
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
    CREATE TABLE IF NOT EXISTS bot_group_remote_asks_scanned (id INTEGER PRIMARY KEY CHECK (id = 1), sequence INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_group_remote_handoffs (
      mail_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, message_id TEXT NOT NULL, request_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_remote_handoffs_group ON bot_group_remote_handoffs(group_id);
    CREATE TRIGGER IF NOT EXISTS bot_groups_drop_remote_handoffs AFTER DELETE ON bot_groups
      BEGIN DELETE FROM bot_group_remote_handoffs WHERE group_id = OLD.id; END;`)
  ensureBotGroupReplyTables(db)
  ensureBotGroupReplyIntents(db)
  for (const [table, field] of KEPT_FIELDS) {
    db.exec(keepFieldTrigger(table, field))
  }
  return indexRemoteAsks(db)
}

export class UnreadableBotGroupError extends Error {}

export type DeletedBotGroupThreadRecords = {
  deletedOperationIds: string[]
  deletedRemoteAskIds: string[]
}

const MessageRecordSchema = lazyZodSchema(() => BotGroupMessageSchema.omit({ sequence: true }))

function messageSidebarPreview(
  message: Omit<BotGroupMessage, 'sequence'>
): { authorName: string | null; text: string; at: number; tie: number } | null {
  let replyCandidate: { authorName: string; text: string; at: number; tie: number } | null = null
  for (const turn of message.turns) {
    if (typeof turn.reply !== 'string' || !turn.reply.trim() || isQuietBotResult(turn.reply)) {
      continue
    }
    const text = sliceAtCodeUnitLimit(turn.reply.replace(/\s+/g, ' ').trim(), 500)
    if (!text) {
      continue
    }
    const at = Math.max(1, turn.endedAt ?? message.createdAt)
    if (!replyCandidate || at >= replyCandidate.at) {
      replyCandidate = { authorName: turn.botName, text, at, tie: 0 }
    }
  }
  for (const ask of message.remoteAsks ?? []) {
    if (ask.reply?.kind !== 'answer') {
      continue
    }
    const text = sliceAtCodeUnitLimit(
      quietBotResultText(ask.reply.text).replace(/\s+/g, ' ').trim(),
      500
    )
    if (!text) {
      continue
    }
    const at = Math.max(1, message.createdAt)
    if (!replyCandidate || at > replyCandidate.at) {
      replyCandidate = { authorName: ask.name, text, at, tie: 0 }
    }
  }
  if (replyCandidate) {
    return replyCandidate
  }
  if (message.author.kind !== 'owner') {
    return null
  }
  const images = message.images ?? []
  const prose = stripSentImagePromptMarkers(message.text, images.length).replace(/\s+/g, ' ').trim()
  const raw = prose
    ? prose
    : images.length === 1
      ? images[0].name
      : images.length > 1
        ? `${images.length} images`
        : ''
  const text = sliceAtCodeUnitLimit(raw, 500)
  return text ? { authorName: null, text, at: message.createdAt, tie: -1 } : null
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

  setBotGroupLatest(groupId: string, latest: BotGroupLatest, order: BotGroupLatestOrder): boolean {
    const text = sliceAtCodeUnitLimit(latest.text.replace(/\s+/g, ' ').trim(), 500)
    const mail = 'mail' in order
    const sequence = mail ? 0 : 'post' in order ? order.post : order.after
    const tie = mail ? order.mail : 'post' in order ? -1 : order.reply
    const replyTie = 'after' in order ? order.tie : undefined
    if (tie > MAX_REPLY_ORDER || (replyTie !== undefined && replyTie > MAX_REPLY_ORDER)) {
      throw new RangeError('Invalid group reply order.')
    }
    const result = this.db
      .prepare(
        `INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?1, iif(?3, json_set(?2, '$.sequence',
         (SELECT coalesce(max(sequence), 0) FROM bot_group_messages WHERE group_id = ?1)), ?2))
       ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest
       WHERE CASE WHEN ${validLatestOrder} THEN
         (json_extract(latest, '$.sequence'), json_extract(latest, '$.tie'), coalesce(json_extract(latest, '$.replyTie'), 0))
         < (json_extract(excluded.latest, '$.sequence'), json_extract(excluded.latest, '$.tie'), coalesce(json_extract(excluded.latest, '$.replyTie'), 0))
         -- Mail times have whole seconds; a time in the future is from before the clock was set back.
         AND (NOT ?3 OR json_extract(latest, '$.at') > ?4 OR
           json_extract(excluded.latest, '$.at') / 1000 >= json_extract(latest, '$.at') / 1000)
       ELSE 1 END`
      )
      .run(
        groupId,
        JSON.stringify({ ...latest, text, sequence, tie, replyTie }),
        mail ? 1 : 0,
        Date.now()
      )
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
        'DELETE FROM bot_group_pending WHERE group_id = ?',
        'DELETE FROM bot_group_messages WHERE group_id = ?',
        'DELETE FROM bot_group_sidebar WHERE group_id = ?',
        'DELETE FROM bot_groups WHERE id = ?'
      ]) {
        this.db.prepare(statement).run(groupId)
      }
    })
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
      this.db
        .prepare(`DELETE FROM bot_group_worker_operations WHERE operation_id IN (${ops})`)
        .run(nextGroup.id, threadId)
      this.db
        .prepare(`DELETE FROM bot_group_peer_mail_operations WHERE operation_id IN (${ops})`)
        .run(nextGroup.id, threadId)
      this.db
        .prepare(`DELETE FROM bot_group_pending WHERE group_id = ? AND operation_id IN (${ops})`)
        .run(nextGroup.id, nextGroup.id, threadId)
      this.db
        .prepare(`DELETE FROM bot_group_operations WHERE message_id IN (${ofThread})`)
        .run(nextGroup.id, threadId)
      this.db
        .prepare(`DELETE FROM bot_group_remote_asks WHERE message_id IN (${ofThread})`)
        .run(nextGroup.id, threadId)
      this.db
        .prepare('DELETE FROM bot_group_posted_replies WHERE group_id = ? AND thread_id = ?')
        .run(nextGroup.id, threadId)
      this.db
        .prepare('DELETE FROM bot_group_reply_intents WHERE group_id = ? AND thread_id = ?')
        .run(nextGroup.id, threadId)
      this.db
        .prepare(
          `DELETE FROM bot_group_messages WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?`
        )
        .run(nextGroup.id, threadId)
      this.putBotGroup(nextGroup)
      this.refreshBotGroupSidebarLatest(nextGroup.id)
    })
    return { deletedOperationIds, deletedRemoteAskIds }
  }

  private refreshBotGroupSidebarLatest(groupId: string): void {
    const latest = this.findLatestRemainingPreview(groupId)
    if (latest) {
      this.db
        .prepare(
          'INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest'
        )
        .run(groupId, JSON.stringify(latest))
    } else {
      this.db.prepare('UPDATE bot_group_sidebar SET latest = NULL WHERE group_id = ?').run(groupId)
    }
  }

  private findLatestRemainingPreview(
    groupId: string
  ): { authorName: string | null; text: string; at: number; sequence: number; tie: number } | null {
    const stmt = this.db.prepare(
      'SELECT sequence, record FROM bot_group_messages WHERE group_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT 40'
    )
    let before = Number.MAX_SAFE_INTEGER
    for (;;) {
      const rows = stmt.all(groupId, before)
      if (rows.length === 0) {
        return null
      }
      for (const row of rows) {
        const parsed = MessageRecordSchema.safeParse(parseRecord(row.record))
        if (!parsed.success) {
          continue
        }
        const preview = messageSidebarPreview(parsed.data)
        if (preview) {
          return { ...preview, sequence: Number(row.sequence) }
        }
      }
      before = Number(rows.at(-1)?.sequence ?? 0)
      if (rows.length < 40 || before <= 0) {
        return null
      }
    }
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
