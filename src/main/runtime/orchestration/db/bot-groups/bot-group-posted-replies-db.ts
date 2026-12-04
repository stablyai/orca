import { setImmediate } from 'node:timers/promises'
import type { BotGroupReplyRange } from '../../../../../shared/bots/bot-group-command-schemas'
import {
  BotGroupTurnSchema,
  type BotGroupMessage,
  type BotGroupPostedReply,
  type BotGroupReplyOrder
} from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'

const DETACHED_REPLY_LIMIT = 40
const FULL_WAKE_RECORD_LIMIT = 32 * 1024

export function ensureBotGroupReplyTables({ db }: OrchestrationDbConnection): void {
  const settled = `json_type(NEW.record, '$.turns[0].reply') IS NOT NULL
    OR json_type(NEW.record, '$.turns[0].error') IS NOT NULL
    OR json_extract(NEW.record, '$.turns[0].revoked') IS 1`
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_posted_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL UNIQUE,
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, after_sequence INTEGER NOT NULL,
      reply_order INTEGER NOT NULL, turn_excerpt TEXT);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_room
      ON bot_group_posted_replies(group_id, thread_id, after_sequence);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_commit
      ON bot_group_posted_replies(group_id, thread_id, id);
    CREATE TABLE IF NOT EXISTS bot_group_mail_reply_wakes (message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL);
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
      BEGIN DELETE FROM bot_group_posted_replies WHERE message_id = OLD.id; END;`)
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_reply_anchors (
      sequence INTEGER PRIMARY KEY, group_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at INTEGER);
    CREATE INDEX IF NOT EXISTS bot_group_reply_anchor_time
      ON bot_group_reply_anchors(group_id, thread_id, created_at, sequence);
    CREATE INDEX IF NOT EXISTS bot_group_reply_anchor_sequence ON bot_group_reply_anchors(group_id, thread_id, sequence);
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_delete_reply_anchor AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_reply_anchors WHERE sequence = OLD.sequence; END;`)
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('bot_group_posted_replies') WHERE name = 'turn_excerpt'"
      )
      .get()
  ) {
    db.exec('ALTER TABLE bot_group_posted_replies ADD COLUMN turn_excerpt TEXT')
  }
}

export function postBotGroupReply(
  this: OrchestrationDbConnection,
  message: BotGroupMessage,
  order: BotGroupReplyOrder,
  reply = message.turns[0]?.reply
): boolean {
  const turn = message.turns[0]!
  const { frozenItems: _frozen, handedOff: _handoffs, mailed: _mailed, ...excerpt } = turn
  const inserted = this.db
    .prepare(`INSERT INTO bot_group_posted_replies
       (operation_id, message_id, group_id, thread_id, after_sequence, reply_order, turn_excerpt)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(
      turn.operationId,
      message.id,
      message.groupId,
      message.threadId ?? '',
      order.after,
      order.reply,
      JSON.stringify({ ...excerpt, reply })
    )
  return Number(inserted.changes) > 0
}

type ReplyWake = { position: { anchor: number; id: number }; reply: BotGroupPostedReply | null }

function replyWake({ db }: OrchestrationDbConnection, row: Record<string, unknown>): ReplyWake {
  const position = { anchor: Number(row.after_sequence), id: Number(row.id) }
  // Keep oversized frozen journals in SQLite. Their saved reply text still renders after removal.
  const stored = db
    .prepare(`SELECT CASE WHEN octet_length(m.record) <= ? THEN json_extract(m.record, '$.turns[0]')
           ELSE coalesce(p.turn_excerpt, json_remove(json_extract(m.record, '$.turns[0]'), '$.frozenItems')) END AS turn,
           p.turn_excerpt IS NULL AND octet_length(m.record) > ? AS legacy_archive
      FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id WHERE p.id = ?`)
    .get(FULL_WAKE_RECORD_LIMIT, FULL_WAKE_RECORD_LIMIT, position.id)
  const turn =
    typeof stored?.turn === 'string'
      ? BotGroupTurnSchema.safeParse(JSON.parse(stored.turn)).data
      : undefined
  if (!turn || turn.operationId !== row.operation_id) {
    return { position, reply: null }
  }
  if (stored?.legacy_archive === 1) {
    db.prepare('UPDATE bot_group_posted_replies SET turn_excerpt = ? WHERE id = ?').run(
      String(stored.turn),
      position.id
    )
  }
  const { handedOff: _handedOff, mailed: _mailed, ...visible } = turn
  const workers = db
    .prepare(
      'SELECT dispatch_id FROM bot_group_worker_operations WHERE operation_id = ? ORDER BY rowid LIMIT 256'
    )
    .all(turn.operationId)
  return {
    position,
    reply: {
      order: { after: position.anchor, reply: Number(row.reply_order) },
      turn: { ...visible, workerDispatchIds: workers.map((worker) => String(worker.dispatch_id)) }
    }
  }
}

export function latestBotGroupReplyId(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined
): number {
  return Number(
    this.db
      .prepare(`SELECT max(id) AS id FROM bot_group_posted_replies
    WHERE group_id = ? AND thread_id = ?`)
      .get(groupId, threadId ?? '')?.id ?? 0
  )
}

/** Select cheap placement rows first, then hydrate one at a time as the reply can accept them. */
export function* listBotGroupRoomReplyWakes(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  { first, last, afterId, throughId, after }: BotGroupReplyRange
): Generator<ReplyWake> {
  const select = `SELECT id, operation_id, after_sequence, reply_order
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
  const copy = db.prepare(`INSERT INTO bot_group_reply_anchors
    SELECT sequence, group_id, coalesce(json_extract(record, '$.threadId'), ''), json_extract(record, '$.createdAt')
    FROM bot_group_messages INDEXED BY bot_group_messages_thread WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?
    AND sequence > coalesce((SELECT max(sequence) FROM bot_group_reply_anchors WHERE group_id = ? AND thread_id = ?), 0)
    AND sequence <= ? ORDER BY sequence LIMIT 16`)
  while (isCurrent()) {
    if (Number(copy.run(...scope, ...scope, latest).changes) === 0) {
      const row = db
        .prepare(`SELECT sequence FROM bot_group_reply_anchors WHERE group_id = ? AND thread_id = ?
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
