import type { BotGroupReplyRefresh } from '../../../../../shared/bots/bot-group-command-schemas'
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
      BEGIN DELETE FROM bot_group_posted_replies WHERE message_id = OLD.id; END;`)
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
  order: BotGroupReplyOrder
): void {
  const turn = message.turns[0]
  if (!turn) {
    return
  }
  const { frozenItems: _frozen, handedOff: _handoffs, mailed: _mailed, ...excerpt } = turn
  this.db
    .prepare(`INSERT INTO bot_group_posted_replies
       (operation_id, message_id, group_id, thread_id, after_sequence, reply_order, turn_excerpt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(
      turn.operationId,
      message.id,
      message.groupId,
      message.threadId ?? '',
      order.after,
      order.reply,
      JSON.stringify(excerpt)
    )
}

type ReplyWake = { commit: number; reply: BotGroupPostedReply | null }

function replyWake({ db }: OrchestrationDbConnection, row: Record<string, unknown>): ReplyWake {
  // Keep oversized frozen journals in SQLite. Their saved reply text still renders after removal.
  const stored = db
    .prepare(`SELECT CASE WHEN octet_length(m.record) <= ? THEN json_extract(m.record, '$.turns[0]')
           ELSE p.turn_excerpt END AS turn
      FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id WHERE p.id = ?`)
    .get(FULL_WAKE_RECORD_LIMIT, Number(row.id))
  const turn =
    typeof stored?.turn === 'string'
      ? BotGroupTurnSchema.safeParse(JSON.parse(stored.turn)).data
      : undefined
  if (!turn || turn.operationId !== row.operation_id) {
    return { commit: Number(row.id), reply: null }
  }
  const { handedOff: _handedOff, mailed: _mailed, ...visible } = turn
  const workers = db
    .prepare(
      'SELECT dispatch_id FROM bot_group_worker_operations WHERE operation_id = ? ORDER BY rowid'
    )
    .all(turn.operationId)
  return {
    commit: Number(row.id),
    reply: {
      order: { after: Number(row.after_sequence), reply: Number(row.reply_order) },
      turn: { ...visible, workerDispatchIds: workers.map((worker) => String(worker.dispatch_id)) }
    }
  }
}

/** Wakes outside the page, with one shared limit for its history and late commits. */
export function listBotGroupRoomReplyWakes(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  firstSequence: number,
  beforeSequence: number | undefined,
  refresh: BotGroupReplyRefresh | undefined,
  revision: number
): { wakes: ReplyWake[]; updates: ReplyWake[]; replyCursor?: number } {
  const scope = [groupId, threadId ?? ''] as const
  const joined = beforeSequence === undefined && refresh && refresh.throughSequence >= firstSequence
  const cursor =
    beforeSequence === undefined
      ? Number(
          this.db
            .prepare(
              'SELECT max(id) AS id FROM bot_group_posted_replies WHERE group_id = ? AND thread_id = ?'
            )
            .get(...scope)?.id ?? 0
        )
      : undefined
  const select = `SELECT p.id, p.message_id, p.operation_id, p.after_sequence, p.reply_order
    FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id
    WHERE p.group_id = ? AND p.thread_id = ? AND m.sequence < ?`
  const updates =
    joined && cursor !== undefined && refresh.afterId < cursor
      ? this.db
          .prepare(`${select} AND p.id > ? ORDER BY p.id LIMIT ?`)
          .all(...scope, firstSequence, refresh.afterId, DETACHED_REPLY_LIMIT)
      : []
  const wakes =
    (joined && refresh.revision === revision) || updates.length === DETACHED_REPLY_LIMIT
      ? []
      : this.db
          .prepare(`${select} AND p.after_sequence >= ? AND p.after_sequence < ? AND p.id <= ?
        ORDER BY p.after_sequence DESC, p.id DESC LIMIT ?`)
          .all(
            ...scope,
            firstSequence,
            firstSequence,
            beforeSequence ?? Number.MAX_SAFE_INTEGER,
            joined ? refresh.afterId : Number.MAX_SAFE_INTEGER,
            DETACHED_REPLY_LIMIT - updates.length
          )
  return {
    wakes: wakes.map((row) => replyWake(this, row)),
    updates: updates.map((row) => replyWake(this, row)),
    ...(cursor === undefined ? {} : { replyCursor: cursor })
  }
}

export function latestBotGroupRoomSequence(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  beforeSequence = Number.MAX_SAFE_INTEGER
): number {
  const row = this.db
    .prepare(`SELECT sequence FROM bot_group_messages WHERE group_id = ? AND sequence < ?
      AND coalesce(json_extract(record, '$.threadId'), '') = ? ORDER BY sequence DESC LIMIT 1`)
    .get(groupId, beforeSequence, threadId ?? '')
  return Number(row?.sequence ?? 0)
}

export const botGroupReplyDbMethods = {
  latestBotGroupRoomSequence,
  listBotGroupRoomReplyWakes,
  postBotGroupReply
}
