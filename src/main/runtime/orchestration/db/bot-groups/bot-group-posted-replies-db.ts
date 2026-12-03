import type {
  BotGroupMessage,
  BotGroupReplyOrder
} from '../../../../../shared/bots/bot-group-schema'
import type { BotGroupReplyRefresh } from '../../../../../shared/bots/bot-group-command-schemas'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { messageRowFromDb, POSTED_REPLY_COLUMNS } from './bot-group-messages-db'

export function ensureBotGroupReplyTables(conn: OrchestrationDbConnection): void {
  const settled = `json_type(NEW.record, '$.turns[0].reply') IS NOT NULL
    OR json_type(NEW.record, '$.turns[0].error') IS NOT NULL
    OR json_extract(NEW.record, '$.turns[0].revoked') IS 1`
  conn.db.exec(`CREATE TABLE IF NOT EXISTS bot_group_posted_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL UNIQUE,
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, after_sequence INTEGER NOT NULL,
      reply_order INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_room
      ON bot_group_posted_replies(group_id, thread_id, after_sequence);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_commit
      ON bot_group_posted_replies(group_id, thread_id, id);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_order ON bot_group_posted_replies(reply_order);
    CREATE TABLE IF NOT EXISTS bot_group_mail_reply_wakes (message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_mail_reply_wakes_session ON bot_group_mail_reply_wakes(session_id);
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_drop_mail_reply_wake AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_mail_reply_wakes WHERE message_id = OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_update_mail_reply_wake AFTER UPDATE OF record ON bot_group_messages
      WHEN substr(NEW.id, 1, 5) = 'mail:' AND
        coalesce(json_extract(NEW.record, '$.mailFollowUp'), json_extract(OLD.record, '$.mailFollowUp')) IS 1
      BEGIN
        DELETE FROM bot_group_mail_reply_wakes WHERE message_id = NEW.id AND (${settled});
        INSERT OR IGNORE INTO bot_group_mail_reply_wakes(message_id, session_id)
          SELECT NEW.id, json_extract(NEW.record, '$.turns[0].sessionId') WHERE NOT (${settled});
      END;
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_drop_posted_reply AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_posted_replies WHERE message_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS bot_group_reply_intents (
      reply_order INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      group_id TEXT NOT NULL, thread_id TEXT, after_sequence INTEGER NOT NULL, ended_at INTEGER NOT NULL,
      UNIQUE(session_id, turn_id));
    CREATE INDEX IF NOT EXISTS bot_group_reply_intents_group ON bot_group_reply_intents(group_id);
    CREATE TRIGGER IF NOT EXISTS bot_groups_drop_reply_intents AFTER DELETE ON bot_groups
      BEGIN DELETE FROM bot_group_reply_intents WHERE group_id = OLD.id; END;`)
}

export function hasBotGroupMailReplyWake(
  this: OrchestrationDbConnection,
  sessionId: string
): boolean {
  return (
    this.db
      .prepare('SELECT 1 FROM bot_group_mail_reply_wakes WHERE session_id = ? LIMIT 1')
      .get(sessionId) !== undefined
  )
}

export function storedReplyPlacement(row: Record<string, unknown>): BotGroupMessage['postedReply'] {
  return typeof row.operation_id === 'string'
    ? {
        operationId: row.operation_id,
        after: Number(row.after_sequence),
        reply: Number(row.reply_order)
      }
    : undefined
}

export function recordMailWake(
  conn: OrchestrationDbConnection,
  message: Omit<BotGroupMessage, 'sequence'>
): void {
  if (message.mailFollowUp && message.turns[0]) {
    conn.db
      .prepare(
        'INSERT OR IGNORE INTO bot_group_mail_reply_wakes(message_id, session_id) VALUES (?, ?)'
      )
      .run(message.id, message.turns[0].sessionId)
  }
}

export type BotGroupReplyIntent = BotGroupReplyOrder & {
  sessionId: string
  turnId: string
  groupId: string
  threadId: string | undefined
  endedAt: number
}

const INTENT_COLUMNS =
  'session_id, turn_id, group_id, thread_id, after_sequence, reply_order, ended_at'

function replyIntent(row: Record<string, unknown>): BotGroupReplyIntent {
  return {
    sessionId: String(row.session_id),
    turnId: String(row.turn_id),
    groupId: String(row.group_id),
    threadId: typeof row.thread_id === 'string' ? row.thread_id : undefined,
    after: Number(row.after_sequence),
    reply: Number(row.reply_order),
    endedAt: Number(row.ended_at)
  }
}

export function reserveBotGroupReplyIntent(
  this: OrchestrationDbConnection,
  intent: BotGroupReplyIntent
): BotGroupReplyIntent {
  this.db
    .prepare(`INSERT INTO bot_group_reply_intents(${INTENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, turn_id) DO NOTHING`)
    .run(
      intent.sessionId,
      intent.turnId,
      intent.groupId,
      intent.threadId ?? null,
      intent.after,
      intent.reply,
      intent.endedAt
    )
  const row = this.db
    .prepare(`SELECT ${INTENT_COLUMNS} FROM bot_group_reply_intents
    WHERE session_id = ? AND turn_id = ?`)
    .get(intent.sessionId, intent.turnId)
  return row ? replyIntent(row) : intent
}

export function deleteBotGroupReplyIntent(this: OrchestrationDbConnection, order: number): void {
  this.db.prepare('DELETE FROM bot_group_reply_intents WHERE reply_order = ?').run(order)
}

export function listBotGroupReplyIntents(
  this: OrchestrationDbConnection,
  afterOrder: number
): BotGroupReplyIntent[] {
  return this.db
    .prepare(`SELECT ${INTENT_COLUMNS} FROM bot_group_reply_intents
      WHERE reply_order > ? ORDER BY reply_order LIMIT 32`)
    .all(afterOrder)
    .map(replyIntent)
}

export function storedBotGroupReplyOrder(this: OrchestrationDbConnection): number {
  const row = this.db
    .prepare(`SELECT max(
    coalesce((SELECT max(reply_order) FROM bot_group_posted_replies), 0),
    coalesce((SELECT max(reply_order) FROM bot_group_reply_intents), 0),
    coalesce((SELECT max(json_extract(latest, '$.tie')) FROM bot_group_sidebar WHERE json_valid(latest)), 0)
  ) AS reply_order`)
    .get()
  return Number(row?.reply_order ?? 0)
}

/** Wakes from older history whose replies belong on this page or arrived since it was read. */
export function listBotGroupRoomReplyWakes(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  firstSequence: number,
  beforeSequence: number | undefined,
  refresh: (BotGroupReplyRefresh & { readPage: boolean }) | undefined
): { wakes: BotGroupMessage[]; replyCursor?: number } {
  const scope = [groupId, threadId ?? ''] as const
  const replyWakes = `SELECT m.sequence, m.record, ${POSTED_REPLY_COLUMNS}
  FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id
  WHERE p.group_id = ? AND p.thread_id = ?`
  const joined = beforeSequence === undefined && refresh && refresh.throughSequence >= firstSequence
  const wakes =
    joined && !refresh.readPage
      ? []
      : this.db
          .prepare(
            `${replyWakes} AND p.after_sequence >= ? AND p.after_sequence < ? AND m.sequence < ?`
          )
          .all(...scope, firstSequence, beforeSequence ?? Number.MAX_SAFE_INTEGER, firstSequence)
  if (beforeSequence !== undefined) {
    return { wakes: wakes.map((row) => messageRowFromDb(this, row)) }
  }
  const latest = this.db
    .prepare(
      'SELECT max(id) AS id FROM bot_group_posted_replies WHERE group_id = ? AND thread_id = ?'
    )
    .get(...scope)
  const replyCursor = Number(latest?.id ?? 0)
  // Commit order lets a delayed journal read publish into a page the reader already loaded.
  const updates =
    joined && refresh.afterId < replyCursor
      ? this.db
          .prepare(`${replyWakes} AND p.id > ? AND m.sequence < ? AND p.after_sequence < ?`)
          .all(
            ...scope,
            refresh.afterId,
            firstSequence,
            refresh.readPage ? firstSequence : Number.MAX_SAFE_INTEGER
          )
      : []
  return { wakes: wakes.concat(updates).map((row) => messageRowFromDb(this, row)), replyCursor }
}

export function postBotGroupReply(
  this: OrchestrationDbConnection,
  message: Pick<BotGroupMessage, 'id' | 'groupId' | 'threadId'>,
  operationId: string,
  order: BotGroupReplyOrder
): void {
  this.db
    .prepare(
      `INSERT INTO bot_group_posted_replies
       (operation_id, message_id, group_id, thread_id, after_sequence, reply_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(operationId, message.id, message.groupId, message.threadId ?? '', order.after, order.reply)
}

export const botGroupReplyDbMethods = {
  deleteBotGroupReplyIntent,
  hasBotGroupMailReplyWake,
  listBotGroupReplyIntents,
  listBotGroupRoomReplyWakes,
  postBotGroupReply,
  reserveBotGroupReplyIntent,
  storedBotGroupReplyOrder
}
