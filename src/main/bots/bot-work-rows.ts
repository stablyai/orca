// The bot work table as SQLite holds it: its schema, the columns later builds added, and its rows read.
import { createHash, randomUUID } from 'node:crypto'
import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { CONNECTOR_SOURCES } from '../../shared/connectors/external-conversation-link'
import type { BotWorkAddress, BotWorkRef, BotWorkRow } from './bot-work-store'

export const BOT_WORK_CLOSE_REASONS = [
  'stopped',
  'task_gone',
  'workspace_gone',
  'thread_gone',
  'owner_reset',
  'superseded',
  'bot_gone',
  'start_failed'
] as const
export type BotWorkCloseReason = (typeof BOT_WORK_CLOSE_REASONS)[number]

export const BOT_WORK_SCHEMA = `
CREATE TABLE IF NOT EXISTS bot_work (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  dispatch_id TEXT NOT NULL,
  host TEXT NOT NULL,
  asked_in_app INTEGER NOT NULL DEFAULT 0,
  current INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  close_reason TEXT,
  forgotten INTEGER NOT NULL DEFAULT 0,
  UNIQUE (bot_id, source, external_id, generation)
);
DROP INDEX IF EXISTS bot_work_live_address;
CREATE UNIQUE INDEX IF NOT EXISTS bot_work_current_address
  ON bot_work (bot_id, source, external_id) WHERE closed_at IS NULL AND current = 1;
CREATE INDEX IF NOT EXISTS idx_bot_work_live_bot
  ON bot_work (bot_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_bot_work_legacy_reset
  ON bot_work (bot_id, source, external_id) WHERE close_reason = 'owner_reset' AND forgotten = 0;
-- A reset outlives the work rows it hid. Retain one opaque boundary per reset address.
CREATE TABLE IF NOT EXISTS bot_work_resets (
  address_hash TEXT PRIMARY KEY,
  token TEXT NOT NULL
) WITHOUT ROWID;
-- A prune batch can remove a legacy marker before the work it hid.
CREATE TRIGGER IF NOT EXISTS bot_work_preserve_legacy_reset AFTER DELETE ON bot_work
WHEN OLD.close_reason = 'owner_reset' AND OLD.forgotten = 0
BEGIN
  UPDATE bot_work SET forgotten = 1
    WHERE bot_id = OLD.bot_id AND source = OLD.source AND external_id = OLD.external_id
      AND closed_at IS NOT NULL AND forgotten = 0 AND close_reason <> 'owner_reset'
      AND (generation < OLD.generation OR closed_at <= OLD.closed_at);
END;
CREATE INDEX IF NOT EXISTS idx_bot_work_closed_at
  ON bot_work (closed_at) WHERE closed_at IS NOT NULL;
-- From builds that tracked each row's pull request and woke the bot on it.
DROP INDEX IF EXISTS bot_work_live_pr;
DROP TABLE IF EXISTS bot_pr_wakes;
DROP TABLE IF EXISTS bot_pr_pending;
DROP TABLE IF EXISTS bot_pr_flushed;
`

// Older resets recorded a date and generation instead of marking the whole conversation.
export const RECENT_CLOSED_WORK = `SELECT work.* FROM bot_work AS work
         WHERE work.bot_id = ? AND work.closed_at >= ? AND work.forgotten = 0
           AND work.close_reason IN ('stopped', 'start_failed', 'workspace_gone', 'task_gone')
           AND NOT EXISTS (
             SELECT 1 FROM bot_work AS reset
             WHERE reset.bot_id = work.bot_id AND reset.source = work.source
               AND reset.external_id = work.external_id
               AND reset.close_reason = 'owner_reset' AND reset.forgotten = 0
               AND (reset.generation > work.generation OR reset.closed_at >= work.closed_at)
           )
         ORDER BY work.closed_at DESC, work.created_at DESC, work.id
         LIMIT 50`

export function text(row: SqliteRow, column: string): string {
  const value = row[column]
  return typeof value === 'string' ? value : String(value ?? '')
}

export function integer(row: SqliteRow, column: string): number | null {
  const value = row[column]
  return typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : null
}

// Builds before 'chat' skip its rows here, as any build skips a source it doesn't know.
const BOT_WORK_SOURCES = [...CONNECTOR_SOURCES, 'chat'] as const

export function isKnownBotWorkSource(value: unknown): boolean {
  return BOT_WORK_SOURCES.some((entry) => entry === value)
}

export function rowOf(row: SqliteRow): BotWorkRow | null {
  const source = BOT_WORK_SOURCES.find((entry) => entry === row.source)
  const reason = BOT_WORK_CLOSE_REASONS.find((entry) => entry === row.close_reason) ?? null
  if (!source) {
    return null
  }
  return {
    rowId: text(row, 'id'),
    generation: integer(row, 'generation') ?? 0,
    botId: text(row, 'bot_id'),
    address: { source, externalId: text(row, 'external_id') },
    taskId: text(row, 'task_id'),
    dispatchId: text(row, 'dispatch_id'),
    host: text(row, 'host'),
    current: integer(row, 'current') !== 0,
    askedInApp: integer(row, 'asked_in_app') === 1,
    createdAt: integer(row, 'created_at') ?? 0,
    closedAt: integer(row, 'closed_at'),
    closeReason: reason
  }
}

export const ADDED_COLUMNS = [
  ['current', 'INTEGER NOT NULL DEFAULT 1'],
  ['asked_in_app', 'INTEGER NOT NULL DEFAULT 0'],
  ['forgotten', 'INTEGER NOT NULL DEFAULT 0']
] as const

export function resetKey(botId: string, address: BotWorkAddress): string {
  return createHash('sha256')
    .update(JSON.stringify([botId, address.source, address.externalId]))
    .digest('hex')
}

/** Change the launch boundary and forget the rows atomically, including across DB connections. */
export function forgetBotWork(
  db: SyncDatabase,
  botId: string,
  address: BotWorkAddress,
  now: number
): boolean {
  db.exec('BEGIN IMMEDIATE')
  try {
    const changed =
      db
        .prepare(
          `UPDATE bot_work
           SET close_reason = CASE WHEN closed_at IS NULL THEN 'owner_reset' ELSE close_reason END,
               closed_at = COALESCE(closed_at, ?), forgotten = 1
           WHERE bot_id = ? AND source = ? AND external_id = ? AND forgotten = 0`
        )
        .run(now, botId, address.source, address.externalId).changes > 0
    // A launch prepared before an empty forget can still register after this transaction.
    db.prepare(
      `INSERT INTO bot_work_resets (address_hash, token) VALUES (?, ?)
       ON CONFLICT(address_hash) DO UPDATE SET token = excluded.token`
    ).run(resetKey(botId, address), randomUUID())
    db.exec('COMMIT')
    return changed
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

export function openBotWorkRefs(db: SyncDatabase, refs: readonly BotWorkRef[]): boolean[] {
  if (refs.length === 0) {
    return []
  }
  const open = new Set(
    db
      .prepare(
        `SELECT bot_work.id, bot_work.generation, bot_work.source
             FROM json_each(?) AS wanted
             JOIN bot_work
               ON bot_work.id = json_extract(wanted.value, '$.rowId')
              AND bot_work.generation = json_extract(wanted.value, '$.generation')
            WHERE bot_work.closed_at IS NULL`
      )
      .all(JSON.stringify(refs))
      .flatMap((row) =>
        isKnownBotWorkSource(row.source)
          ? [`${text(row, 'id')}\0${integer(row, 'generation') ?? 0}`]
          : []
      )
  )
  return refs.map((ref) => open.has(`${ref.rowId}\0${ref.generation}`))
}
