import { setImmediate } from 'node:timers/promises'
import type { BotGroupReplyRange } from '../../../../../shared/bots/bot-group-command-schemas'
import {
  BotGroupQuestionSchema,
  BotGroupTurnSchema,
  type BotGroupMessage,
  type BotGroupPostedReply,
  type BotGroupReplyOrder,
  type BotGroupTurn
} from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'

const DETACHED_REPLY_LIMIT = 40
const FULL_WAKE_RECORD_LIMIT = 32 * 1024
const POSTED_REPLIES = `bot_group_posted_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL,
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, after_sequence INTEGER NOT NULL,
      reply_order INTEGER NOT NULL, turn_excerpt TEXT, reply_tie INTEGER, question TEXT)`

/** Older builds kept one reply per message; several members can answer one post. Row ids and their
 *  counter stay, since clients page by them. */
function allowSeveralRepliesPerMessage({ db }: OrchestrationDbConnection): void {
  const onePerMessage = db
    .prepare(`SELECT 1 FROM pragma_index_list('bot_group_posted_replies') i
      JOIN pragma_index_info(i.name) c WHERE i."unique" = 1 AND c.name = 'message_id'`)
    .get()
  if (!onePerMessage) {
    return
  }
  const columns =
    'id, operation_id, message_id, group_id, thread_id, after_sequence, reply_order, turn_excerpt, reply_tie'
  db.exec('SAVEPOINT several_replies')
  try {
    // The trigger names the table, so a rename would carry it along; it is created again below.
    db.exec(`DROP TRIGGER IF EXISTS bot_group_messages_drop_posted_reply;
      ALTER TABLE bot_group_posted_replies RENAME TO bot_group_posted_replies_previous;
      CREATE TABLE ${POSTED_REPLIES};
      INSERT INTO bot_group_posted_replies(${columns}) SELECT ${columns} FROM bot_group_posted_replies_previous;
      DELETE FROM sqlite_sequence WHERE name = 'bot_group_posted_replies';
      INSERT INTO sqlite_sequence(name, seq)
        SELECT 'bot_group_posted_replies', seq FROM sqlite_sequence WHERE name = 'bot_group_posted_replies_previous';
      DROP TABLE bot_group_posted_replies_previous;
      RELEASE several_replies;`)
  } catch (error) {
    db.exec('ROLLBACK TO several_replies; RELEASE several_replies')
    throw error
  }
}

export function ensureBotGroupReplyTables({ db }: OrchestrationDbConnection): void {
  const legacy = db
    .prepare(`SELECT 1 FROM pragma_table_info('bot_group_mail_reply_wakes')
    WHERE name = 'message_id' AND pk = 1`)
    .get()
  if (legacy) {
    db.exec('SAVEPOINT mail_wake_cursor')
    try {
      db.exec(`
      DROP TRIGGER IF EXISTS bot_group_messages_drop_mail_reply_wake;
      DROP TRIGGER IF EXISTS bot_group_messages_insert_mail_reply_wake;
      DROP TRIGGER IF EXISTS bot_group_messages_update_mail_reply_wake;
      ALTER TABLE bot_group_mail_reply_wakes RENAME TO bot_group_mail_reply_wakes_previous;
      CREATE TABLE bot_group_mail_reply_wakes (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL);
      INSERT INTO bot_group_mail_reply_wakes(id, message_id, session_id)
        SELECT rowid, message_id, session_id FROM bot_group_mail_reply_wakes_previous;
      DROP TABLE bot_group_mail_reply_wakes_previous;
      RELEASE mail_wake_cursor;`)
    } catch (error) {
      db.exec('ROLLBACK TO mail_wake_cursor; RELEASE mail_wake_cursor')
      throw error
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS ${POSTED_REPLIES}`)
  const present = db.prepare("SELECT name FROM pragma_table_info('bot_group_posted_replies')").all()
  for (const [name, type] of [
    ['turn_excerpt', 'TEXT'],
    ['reply_tie', 'INTEGER']
  ]) {
    if (!present.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE bot_group_posted_replies ADD COLUMN ${name} ${type}`)
    }
  }
  allowSeveralRepliesPerMessage({ db })
  const settled = `json_type(NEW.record, '$.turns[0].reply') IS NOT NULL
    OR json_type(NEW.record, '$.turns[0].error') IS NOT NULL
    OR json_extract(NEW.record, '$.turns[0].revoked') IS 1`
  db.exec(`CREATE INDEX IF NOT EXISTS bot_group_posted_replies_room
      ON bot_group_posted_replies(group_id, thread_id, after_sequence);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_commit
      ON bot_group_posted_replies(group_id, thread_id, id);
    CREATE TABLE IF NOT EXISTS bot_group_mail_reply_wakes (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_mail_reply_wakes_session ON bot_group_mail_reply_wakes(session_id);
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_drop_mail_reply_wake AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_mail_reply_wakes WHERE message_id = OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_insert_mail_reply_wake AFTER INSERT ON bot_group_messages
      WHEN substr(NEW.id, 1, 5) = 'mail:' AND json_extract(NEW.record, '$.mailFollowUp') IS 1
        AND NOT (${settled})
      BEGIN INSERT OR IGNORE INTO bot_group_mail_reply_wakes(message_id, session_id)
        VALUES (NEW.id, json_extract(NEW.record, '$.turns[0].sessionId')); END;
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_update_mail_reply_wake AFTER UPDATE OF record ON bot_group_messages
      WHEN substr(NEW.id, 1, 5) = 'mail:' AND NEW.record <> OLD.record AND
        coalesce(json_extract(NEW.record, '$.mailFollowUp'), json_extract(OLD.record, '$.mailFollowUp')) IS 1
      BEGIN
        DELETE FROM bot_group_mail_reply_wakes WHERE message_id = NEW.id AND (${settled});
        INSERT OR IGNORE INTO bot_group_mail_reply_wakes(message_id, session_id)
          SELECT NEW.id, json_extract(NEW.record, '$.turns[0].sessionId') WHERE NOT (${settled});
      END;
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_drop_posted_reply AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_posted_replies WHERE message_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS bot_group_reply_anchor_frontier (
      sequence INTEGER PRIMARY KEY, group_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at INTEGER);
    CREATE INDEX IF NOT EXISTS bot_group_reply_frontier_time
      ON bot_group_reply_anchor_frontier(group_id, thread_id, created_at, sequence);
    CREATE INDEX IF NOT EXISTS bot_group_reply_frontier_sequence ON bot_group_reply_anchor_frontier(group_id, thread_id, sequence);
    CREATE TRIGGER IF NOT EXISTS bot_group_reply_prune_frontier AFTER INSERT ON bot_group_reply_anchor_frontier
      BEGIN DELETE FROM bot_group_reply_anchor_frontier
        WHERE group_id = NEW.group_id AND thread_id = NEW.thread_id AND created_at >= NEW.created_at AND sequence < NEW.sequence; END;
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_delete_reply_frontier AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_reply_anchor_frontier WHERE sequence = OLD.sequence; END;`)
  db.exec(`CREATE INDEX IF NOT EXISTS bot_group_posted_replies_tie
    ON bot_group_posted_replies(reply_tie) WHERE reply_tie IS NOT NULL;
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_message ON bot_group_posted_replies(message_id)`)
}

/** Saves where one turn's end stands. Work carried on to a later end moves there, as a new row that
 *  clients page to; the same end again changes nothing. */
export function postBotGroupReply(
  this: OrchestrationDbConnection,
  message: BotGroupMessage,
  order: BotGroupReplyOrder,
  turn: BotGroupTurn = message.turns[0]!,
  question?: BotGroupPostedReply['question']
): boolean {
  const { id, groupId, threadId } = message
  const {
    operationId,
    frozenItems: _frozen,
    handedOff: _handoffs,
    mailed: _mailed,
    ...excerpt
  } = turn
  const json = JSON.stringify({ ...excerpt, operationId })
  this.db
    .prepare('DELETE FROM bot_group_posted_replies WHERE operation_id = ? AND reply_order < ?')
    .run(operationId, order.reply)
  const inserted = this.db
    .prepare(`INSERT INTO bot_group_posted_replies
      (operation_id, message_id, group_id, thread_id, after_sequence, reply_order, turn_excerpt, reply_tie, question)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(
      operationId,
      id,
      groupId,
      threadId ?? '',
      order.after,
      order.reply,
      json,
      order.tie ?? null,
      question ? JSON.stringify(question) : null
    )
  return Number(inserted.changes) > 0
}

type ReplyWake = { position: { anchor: number; id: number }; reply: BotGroupPostedReply | null }

function replyWake({ db }: OrchestrationDbConnection, row: Record<string, unknown>): ReplyWake {
  const position = { anchor: Number(row.after_sequence), id: Number(row.id) }
  // Keep oversized frozen journals in SQLite. Their saved reply text still renders after removal.
  const stored = db
    .prepare(`SELECT CASE WHEN octet_length(m.record) <= ? THEN 
           (SELECT t.value FROM json_each(m.record, '$.turns') t
             WHERE json_extract(t.value, '$.operationId') = p.operation_id)
           ELSE coalesce(p.turn_excerpt, json_remove(json_extract(m.record, '$.turns[0]'), '$.frozenItems')) END AS turn,
           p.question, p.turn_excerpt IS NULL AND octet_length(m.record) > ? AS legacy_archive
      FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id WHERE p.id = ?`)
    .get(FULL_WAKE_RECORD_LIMIT, FULL_WAKE_RECORD_LIMIT, position.id)
  const raw = stored?.turn
  const turn = typeof raw === 'string' && BotGroupTurnSchema.safeParse(JSON.parse(raw)).data
  if (!turn || turn.operationId !== row.operation_id) {
    return { position, reply: null }
  }
  if (stored?.legacy_archive === 1) {
    const cache = db.prepare('UPDATE bot_group_posted_replies SET turn_excerpt = ? WHERE id = ?')
    cache.run(String(raw), position.id)
  }
  const { handedOff: _handedOff, mailed: _mailed, ...visible } = turn
  const workers = db
    .prepare(`SELECT dispatch_id FROM bot_group_worker_operations
    WHERE operation_id = ? ORDER BY rowid LIMIT 256`)
    .all(turn.operationId)
  const order = {
    after: position.anchor,
    reply: Number(row.reply_order),
    tie: row.reply_tie == null ? undefined : Number(row.reply_tie)
  }
  const workerDispatchIds = workers.map((worker) => String(worker.dispatch_id))
  const question =
    typeof stored?.question === 'string'
      ? BotGroupQuestionSchema.safeParse(JSON.parse(stored.question)).data
      : undefined
  return { position, reply: { order, question, turn: { ...visible, workerDispatchIds } } }
}

export function latestBotGroupReplyId(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined
): number {
  const row = this.db
    .prepare(`SELECT max(id) AS id FROM bot_group_posted_replies
    WHERE group_id = ? AND thread_id = ?`)
    .get(groupId, threadId ?? '')
  return Number(row?.id ?? 0)
}

export function* listBotGroupRoomReplyWakes(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  { first, last, afterId, throughId, after }: BotGroupReplyRange
): Generator<ReplyWake> {
  const select = `SELECT id, operation_id, after_sequence, reply_order, reply_tie
    FROM bot_group_posted_replies WHERE group_id = ? AND thread_id = ?`
  const scope = [groupId, threadId ?? ''] as const
  const anchor = after?.anchor ?? 0
  const same =
    afterId === undefined && after && anchor >= first && anchor <= last
      ? this.db
          .prepare(`${select} AND after_sequence = ? AND id > ? AND id <= ? ORDER BY id LIMIT ?`)
          .all(...scope, anchor, after.id, throughId, DETACHED_REPLY_LIMIT)
      : []
  const limit = DETACHED_REPLY_LIMIT - same.length
  const rows = same.concat(
    afterId !== undefined
      ? this.db
          .prepare(`${select} AND id BETWEEN ? AND ? ORDER BY id LIMIT ?`)
          .all(...scope, Math.max(afterId, after?.id ?? 0) + 1, throughId, limit)
      : this.db
          .prepare(
            `${select} AND after_sequence BETWEEN ? AND ? AND id <= ? ORDER BY after_sequence, id LIMIT ?`
          )
          .all(...scope, Math.max(first, anchor + 1), last, throughId, limit)
  )
  for (const row of rows) {
    yield replyWake(this, row)
  }
}

/** Older rows are projected once in bounded chunks, only when a historical anchor is needed. */
export async function findBotGroupReplyAnchor(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  completedAt: number,
  isCurrent: () => boolean
): Promise<number | undefined> {
  const { db } = this
  const scope = [groupId, threadId ?? ''] as const
  const newest = db
    .prepare(`SELECT sequence, json_extract(record, '$.createdAt') AS at FROM bot_group_messages INDEXED BY bot_group_messages_thread
    WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ? ORDER BY sequence DESC LIMIT 1`)
    .get(...scope)
  const latest = Number(newest?.sequence ?? 0)
  if (Number(newest?.at ?? 0) <= completedAt) {
    return latest
  }
  const copy = db.prepare(`INSERT INTO bot_group_reply_anchor_frontier
    SELECT sequence, group_id, coalesce(json_extract(record, '$.threadId'), ''), json_extract(record, '$.createdAt')
    FROM bot_group_messages INDEXED BY bot_group_messages_thread WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?
    AND sequence > coalesce((SELECT max(sequence) FROM bot_group_reply_anchor_frontier WHERE group_id = ? AND thread_id = ?), 0)
    AND sequence <= ? ORDER BY sequence LIMIT 16`)
  while (isCurrent()) {
    if (Number(copy.run(...scope, ...scope, latest).changes) === 0) {
      const row = db
        .prepare(`SELECT sequence FROM bot_group_reply_anchor_frontier WHERE group_id = ? AND thread_id = ?
        AND created_at <= ? ORDER BY created_at DESC, sequence DESC LIMIT 1`)
        .get(...scope, completedAt)
      return Number(row?.sequence ?? 0)
    }
    await setImmediate()
  }
  return undefined
}

export const botGroupReplyDbMethods = {
  findBotGroupReplyAnchor,
  latestBotGroupReplyId,
  listBotGroupRoomReplyWakes,
  postBotGroupReply
}
