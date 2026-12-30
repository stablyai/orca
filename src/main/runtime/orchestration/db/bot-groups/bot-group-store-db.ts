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
export type BotGroupLatestOrder =
  | { post: number }
  | { after: number; reply: number; tie?: number; threadId?: string }
  /** An answer from mail, by its reply order: after the group's newest line now, unless a line said later stands. */
  | { mail: number; threadId?: string }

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
    CREATE TABLE IF NOT EXISTS bot_group_remote_asks_scanned (id INTEGER PRIMARY KEY CHECK (id = 1), sequence INTEGER NOT NULL);`)
  ensureBotGroupReplyTables(db)
  ensureBotGroupReplyIntents(db)
  for (const [table, field] of KEPT_FIELDS) {
    db.exec(keepFieldTrigger(table, field))
  }
  return indexRemoteAsks(db)
}

export class UnreadableBotGroupError extends Error {}

/** Only the group row changes on rotation. Keep every session beside its original
 *  message key on disk, even for readers that don't know about mainRooms.
 *  The UI sees the current room as the default and the original one as a tab. */
function swapMainSeats(group: BotGroup, writing: boolean): BotGroup | undefined {
  const ids = group.mainRooms
  if (!ids) {
    return group
  }
  const from = writing ? ids.initial : ids.current
  const to = writing ? ids.current : ids.initial
  const slots = group.threads?.filter((thread) => thread.id === from)
  if (
    slots?.length !== 1 ||
    !slots[0].archivedMain ||
    group.threads?.some((thread) => thread.id === to)
  ) {
    return undefined
  }
  const { members, formerSessionIds, ...rest } = group
  const { members: swapped, formerSessionIds: prior, ...tab } = slots[0]
  return {
    ...rest,
    members: swapped,
    ...(prior && { formerSessionIds: prior }),
    threads: group.threads?.map((thread) =>
      thread === slots[0]
        ? { ...tab, id: to, members, ...(formerSessionIds && { formerSessionIds }) }
        : thread
    )
  }
}

export class BotGroupRecordStore {
  constructor(private readonly db: Database.Database) {}

  private readonly rooms = new Map<string, BotGroup['mainRooms']>()

  private readGroup(record: BotGroup): BotGroup | undefined {
    const group = swapMainSeats(record, false)
    if (group) {
      this.rooms.set(group.id, group.mainRooms)
      return withoutClearedRoster(group)
    }
    this.rooms.delete(record.id)
    return undefined
  }

  private roomKeys(id: string, readingRows = false): BotGroup['mainRooms'] {
    // Recovery can find a message or intent before the first group listing on startup.
    if (!this.rooms.has(id) && this.readBotGroupRecord(id) === 'unreadable' && !readingRows) {
      throw new UnreadableBotGroupError('Could not verify the group record.')
    }
    return this.rooms.get(id)
  }

  storedThreadId(groupId: string, threadId?: string): string | undefined {
    const ids = this.roomKeys(groupId)
    if (!ids) {
      return threadId
    }
    if (threadId === ids.current || threadId === '') {
      throw new Error('This thread is no longer in the group.')
    }
    return threadId === undefined ? ids.current : threadId === ids.initial ? undefined : threadId
  }

  visibleThreadId(groupId: string, threadId?: string): string | undefined {
    // Recovery skips unreadable groups individually, without blocking other pending work.
    const ids = this.roomKeys(groupId, true)
    if (!ids) {
      return threadId
    }
    return threadId === undefined ? ids.initial : threadId === ids.current ? undefined : threadId
  }

  readBotGroupsIncludingLegacy(): (BotGroup | LegacyBotGroup)[] {
    return readRecords(this.db, true).map((record) => {
      if (!('folderWorkspaceId' in record)) {
        return record
      }
      const group = this.readGroup(record)
      if (!group) {
        throw new UnreadableBotGroupError('Could not verify the group record.')
      }
      return group
    })
  }

  listBotGroups(strict = false, possibleSessionId?: string): BotGroup[] {
    return readRecords(this.db, strict, possibleSessionId).flatMap((record) => {
      if (!('folderWorkspaceId' in record)) {
        return []
      }
      const group = this.readGroup(record)
      if (!group && strict) {
        throw new UnreadableBotGroupError('Could not verify the group record.')
      }
      return group ? [group] : []
    })
  }

  listBotGroupListing(): BotGroup[] {
    // Only a post owns its sequence. A legacy reply can be anchored in a different room.
    const rows = this.db
      .prepare(`SELECT group_id, sidebar_order, latest,
        CASE WHEN json_valid(latest) THEN coalesce(json_extract(latest, '$.mainRoom'), '') END AS main_room,
        CASE WHEN json_valid(latest) THEN json_extract(latest, '$.tie') = -1 END AS is_post,
        CASE WHEN json_valid(latest) THEN coalesce(json_extract(latest, '$.threadId'),
          CASE WHEN json_extract(latest, '$.tie') = -1 THEN
            (SELECT json_extract(record, '$.threadId') FROM bot_group_messages
             WHERE group_id = bot_group_sidebar.group_id AND sequence = json_extract(latest, '$.sequence'))
          END,
          '') END AS source_room FROM bot_group_sidebar`)
      .all()
    const sidebar = new Map(rows.map((row) => [row.group_id, row]))
    return this.listBotGroups().map((group) => {
      const row = sidebar.get(group.id)
      // Posts carry storage keys (empty for the first archive). Replies use public room IDs.
      const previousMain =
        group.mainRooms &&
        group.mainRooms.current !== row?.main_room &&
        row?.source_room === (row?.is_post ? row.main_room : '')
      const latest =
        row?.latest && !previousMain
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
    // A reply's ordering anchor can point at the newest post in a different room.
    const threadId = 'post' in order ? undefined : (order.threadId ?? '')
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
        JSON.stringify({
          ...latest,
          text,
          sequence,
          tie,
          replyTie,
          threadId,
          mainRoom: this.roomKeys(groupId)?.current
        }),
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
    return group && group.id === id ? (this.readGroup(group) ?? 'unreadable') : 'unreadable'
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
    const stored = 'folderWorkspaceId' in group ? swapMainSeats(group, true) : group
    if (!stored) {
      throw new UnreadableBotGroupError('Could not verify the group record.')
    }
    this.db
      .prepare(
        'INSERT INTO bot_groups(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record'
      )
      .run(group.id, JSON.stringify({ ...stored, remoteMembers: group.remoteMembers ?? [] }))
    this.rooms.set(group.id, group.mainRooms)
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
    this.rooms.delete(groupId)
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
