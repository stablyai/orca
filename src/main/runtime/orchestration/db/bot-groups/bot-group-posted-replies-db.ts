// Answers an earlier release saved beside their posts. None are added; answers are ordinary lines now.
import type Database from '../../../../sqlite/sync-database'
import type { BotGroupReplyRange } from '../../../../../shared/bots/groups/bot-group-command-schemas'
import {
  BotGroupTurnSchema,
  type BotGroupMessage,
  type BotGroupPostedReply
} from '../../../../../shared/bots/groups/bot-group-schema'

const DETACHED_REPLY_LIMIT = 40
const FULL_WAKE_RECORD_LIMIT = 32 * 1024
export function ensureBotGroupReplyTables(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_posted_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL UNIQUE,
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, after_sequence INTEGER NOT NULL,
      reply_order INTEGER NOT NULL, turn_excerpt TEXT, reply_tie INTEGER);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_room
      ON bot_group_posted_replies(group_id, thread_id, after_sequence);
    CREATE INDEX IF NOT EXISTS bot_group_posted_replies_commit
      ON bot_group_posted_replies(group_id, thread_id, id);
    CREATE TRIGGER IF NOT EXISTS bot_group_messages_drop_posted_reply AFTER DELETE ON bot_group_messages
      BEGIN DELETE FROM bot_group_posted_replies WHERE message_id = OLD.id; END;`)
  const columns = db.prepare("SELECT name FROM pragma_table_info('bot_group_posted_replies')").all()
  for (const [name, type] of [
    ['turn_excerpt', 'TEXT'],
    ['reply_tie', 'INTEGER']
  ]) {
    if (!columns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE bot_group_posted_replies ADD COLUMN ${name} ${type}`)
    }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS bot_group_posted_replies_tie
    ON bot_group_posted_replies(reply_tie) WHERE reply_tie IS NOT NULL`)
}

type ReplyWake = { position: { anchor: number; id: number }; reply: BotGroupPostedReply | null }

export class BotGroupReplyStore {
  constructor(private readonly db: Database.Database) {}

  private replyWake(row: Record<string, unknown>): ReplyWake {
    const { db } = this
    const position = { anchor: Number(row.after_sequence), id: Number(row.id) }
    // Keep oversized frozen journals in SQLite. Their saved reply text still renders after removal.
    const stored = db
      .prepare(`SELECT CASE WHEN octet_length(m.record) <= ? THEN json_extract(m.record, '$.turns[0]')
           ELSE coalesce(p.turn_excerpt, json_remove(json_extract(m.record, '$.turns[0]'), '$.frozenItems')) END AS turn,
           p.turn_excerpt IS NULL AND octet_length(m.record) > ? AS legacy_archive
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
    const { handedOff: _handedOff, mailed: _mailed, wokenMailed: _woken, ...visible } = turn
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
    return { position, reply: { order, turn: { ...visible, workerDispatchIds } } }
  }

  /** Takes a line out of its place, for it to be stored again as the newest. */
  releaseBotGroupMessage({
    id,
    groupId,
    threadId = '',
    turns
  }: Omit<BotGroupMessage, 'sequence'>): void {
    // An answer an earlier release placed after this line goes after the one before it.
    this.db
      .prepare(`WITH line(sequence) AS (SELECT sequence FROM bot_group_messages WHERE id = ?)
        UPDATE bot_group_posted_replies SET after_sequence = coalesce((
          SELECT max(m.sequence) FROM bot_group_messages m, line WHERE m.sequence < line.sequence
            AND m.group_id = ? AND coalesce(json_extract(m.record, '$.threadId'), '') = ?), after_sequence)
        WHERE group_id = ? AND thread_id = ? AND after_sequence = (SELECT sequence FROM line)`)
      .run(id, groupId, threadId, groupId, threadId)
    this.db.prepare('DELETE FROM bot_group_messages WHERE id = ?').run(id)
    for (const { operationId } of turns) {
      this.db.prepare('DELETE FROM bot_group_operations WHERE operation_id = ?').run(operationId)
    }
  }

  latestBotGroupReplyId(groupId: string, threadId: string | undefined): number {
    const row = this.db
      .prepare(`SELECT max(id) AS id FROM bot_group_posted_replies
    WHERE group_id = ? AND thread_id = ?`)
      .get(groupId, threadId ?? '')
    return Number(row?.id ?? 0)
  }

  *listBotGroupRoomReplyWakes(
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
      yield this.replyWake(row)
    }
  }
}
