// Which worker a bot's conversation handed its code work to: links only, never the work's state,
// which is read live from orchestration. SQLite holds the one-live-row-per-address rule. Runs only in
// the bots DB worker; the main side reaches it through bot-work-ops.ts.
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import SyncDatabase from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'
import {
  ADDED_COLUMNS,
  BOT_WORK_SCHEMA,
  integer,
  isKnownBotWorkSource,
  rowOf,
  text,
  type BotWorkCloseReason
} from './bot-work-rows'

/** A connector conversation the work came from: a Slack thread, a Linear issue, a GitHub thread. */
type BotConversationAddress = { source: ConnectorSource; externalId: string }

/** One of the bot's own chats in Orca, by its session id: it has no reply address. */
type BotChatAddress = { source: 'chat'; externalId: string }

/** Where the work came from: a connector conversation, or one of the bot's chats. */
export type BotWorkAddress = BotConversationAddress | BotChatAddress

/** A row as it was read; a close or flag names its generation so a later row is never touched. */
export type BotWorkRef = { rowId: string; generation: number }

/** 'local', or the paired server's environment id. */
export type BotWorkHost = string

export type { BotWorkCloseReason } from './bot-work-rows'

export const BOT_WORK_CLOSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const BOT_WORK_PRUNE_BATCH_LIMIT = 256

export type BotWorkRow = BotWorkRef & {
  botId: string
  address: BotWorkAddress
  taskId: string
  /** The Dispatch the bot's turn started; follow-ups extend its lineage. */
  dispatchId: string
  host: BotWorkHost
  /** The thread's default for follow-ups; a superseded row stays live for its work's links. */
  current: boolean
  /** The turn that started it was asked in Orca, not through the conversation's connector. */
  askedInApp: boolean
  createdAt: number
  closedAt: number | null
  closeReason: BotWorkCloseReason | null
}

export type BotWorkBind = {
  botId: string
  address: BotWorkAddress
  taskId: string
  dispatchId: string
  host: BotWorkHost
  askedInApp?: boolean
}

const BOT_WORK_COLUMNS =
  'id, bot_id, source, external_id, generation, task_id, dispatch_id, host, asked_in_app, current, created_at, closed_at, close_reason'

export class BotWorkStore {
  private constructor(private readonly db: SyncDatabase) {}

  /** Releases the database file, so its folder can be removed (Windows refuses while it is open). */
  dispose(): void {
    this.db.close()
  }

  static open(path: string): BotWorkStore {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true })
    }
    const db = new SyncDatabase(path, { timeout: 5000 })
    db.exec(`
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA journal_size_limit = 8388608;
      PRAGMA temp_store = MEMORY;
    `)
    // A file an earlier build wrote: add its missing columns ahead of the indexes that read them.
    const columns = db.prepare("SELECT name FROM pragma_table_info('bot_work')").all()
    if (columns.length > 0) {
      for (const [name, type] of ADDED_COLUMNS) {
        if (!columns.some((column) => column.name === name)) {
          db.exec(`ALTER TABLE bot_work ADD COLUMN ${name} ${type}`)
        }
      }
    }
    db.exec(BOT_WORK_SCHEMA)
    hardenSqliteDatabaseFiles(path)
    return new BotWorkStore(db)
  }

  private rows(where: string, ...params: (string | number)[]): BotWorkRow[] {
    return this.db
      .prepare(
        `SELECT ${BOT_WORK_COLUMNS} FROM bot_work WHERE ${where} ORDER BY created_at DESC, generation DESC`
      )
      .all(...params)
      .flatMap((row) => rowOf(row) ?? [])
  }

  /** The address's current row: where its thread's follow-ups go. */
  live(botId: string, address: BotWorkAddress): BotWorkRow | null {
    return this.addressRows(botId, address).find((row) => row.current) ?? null
  }

  /** The address's live rows: its current one and the superseded ones still live. */
  addressRows(botId: string, address: BotWorkAddress): BotWorkRow[] {
    return this.rows(
      'bot_id = ? AND source = ? AND external_id = ? AND closed_at IS NULL',
      botId,
      address.source,
      address.externalId
    )
  }

  /** Every live row, current or superseded, or one bot's. */
  liveRows(botId?: string): BotWorkRow[] {
    return botId
      ? this.rows('bot_id = ? AND closed_at IS NULL', botId)
      : this.rows('closed_at IS NULL')
  }

  /** Any row of the bot's, closed ones included until they are pruned. */
  hasAny(botId: string): boolean {
    return (
      this.db.prepare('SELECT 1 FROM bot_work WHERE bot_id = ? LIMIT 1').get(botId) !== undefined
    )
  }

  /** Still live, as this generation. */
  isOpen(ref: BotWorkRef): boolean {
    return (
      this.rows('id = ? AND generation = ? AND closed_at IS NULL', ref.rowId, ref.generation)
        .length > 0
    )
  }

  /** Still live, as each ref's generation, aligned with `refs`; one SQL query for any batch size. */
  isOpenBatch(refs: readonly BotWorkRef[]): boolean[] {
    if (refs.length === 0) {
      return []
    }
    const open = new Set(
      this.db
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

  /** A new generation for this address as its current row, unless one is: storage refuses a second. */
  bind(input: BotWorkBind, now = Date.now()): BotWorkRow | null {
    const { botId, address } = input
    const id = randomUUID()
    const [row] = this.db
      .prepare(
        `INSERT INTO bot_work (id, bot_id, source, external_id, generation, task_id, dispatch_id, host,
           asked_in_app, current, created_at)
         SELECT ?, ?, ?, ?, COALESCE(MAX(generation), 0) + 1, ?, ?, ?, ?, 1, ?
           FROM bot_work WHERE bot_id = ? AND source = ? AND external_id = ?
         ON CONFLICT DO NOTHING
         RETURNING ${BOT_WORK_COLUMNS}`
      )
      .all(
        id,
        botId,
        address.source,
        address.externalId,
        input.taskId,
        input.dispatchId,
        input.host,
        input.askedInApp ? 1 : 0,
        now,
        botId,
        address.source,
        address.externalId
      )
    return row ? rowOf(row) : null
  }

  /** Compare-and-swap: false when the row was already closed or is another generation. */
  close(ref: BotWorkRef, reason: BotWorkCloseReason, now = Date.now()): boolean {
    return (
      this.db
        .prepare(
          `UPDATE bot_work SET closed_at = ?, close_reason = ?
            WHERE id = ? AND generation = ? AND closed_at IS NULL`
        )
        .run(now, reason, ref.rowId, ref.generation).changes > 0
    )
  }

  /** Compare-and-swap batch close in one transaction; returns how many rows were closed. */
  closeBatch(
    entries: readonly { ref: BotWorkRef; reason: BotWorkCloseReason }[],
    now = Date.now()
  ): number {
    if (entries.length === 0) {
      return 0
    }
    const close = this.db.prepare(
      `UPDATE bot_work SET closed_at = ?, close_reason = ?
        WHERE id = ? AND generation = ? AND closed_at IS NULL`
    )
    let closed = 0
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const { ref, reason } of entries) {
        closed += Number(close.run(now, reason, ref.rowId, ref.generation).changes)
      }
      this.db.exec('COMMIT')
      return closed
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  /** Reopens superseded rows for a continued worker lineage without touching any current row. */
  reopenSuperseded(dispatchIds: readonly string[]): number {
    const unique = [...new Set(dispatchIds)]
    if (unique.length === 0) {
      return 0
    }
    return Number(
      this.db
        .prepare(
          `UPDATE bot_work
              SET closed_at = NULL, close_reason = NULL
            WHERE dispatch_id IN (SELECT value FROM json_each(?))
              AND closed_at IS NOT NULL
              AND close_reason = 'superseded'
              AND current = 0`
        )
        .run(JSON.stringify(unique)).changes
    )
  }

  /** Closes live rows for an address and marks retired superseded rows as owner_reset so later
   *  follow-ups cannot reopen forgotten work; returns how many live rows were closed. */
  forgetAddress(botId: string, address: BotWorkAddress, now = Date.now()): number {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const closed = Number(
        this.db
          .prepare(
            `UPDATE bot_work
                SET closed_at = ?, close_reason = 'owner_reset'
              WHERE bot_id = ? AND source = ? AND external_id = ? AND closed_at IS NULL`
          )
          .run(now, botId, address.source, address.externalId).changes
      )
      this.db
        .prepare(
          `UPDATE bot_work
              SET close_reason = 'owner_reset'
            WHERE bot_id = ? AND source = ? AND external_id = ?
              AND closed_at IS NOT NULL AND close_reason = 'superseded'`
        )
        .run(botId, address.source, address.externalId)
      this.db.exec('COMMIT')
      return closed
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  /** This Dispatch becomes the address's current row, in one transaction: the current row, unless it
   *  is already this Dispatch's, steps aside, still live. Concurrent starts each land, newest last. */
  makeCurrent(input: BotWorkBind, now = Date.now()): BotWorkRow | null {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.live(input.botId, input.address)
      if (current?.dispatchId === input.dispatchId) {
        this.db.exec('COMMIT')
        return current
      }
      if (current) {
        this.db
          .prepare(`UPDATE bot_work SET current = 0 WHERE id = ? AND generation = ?`)
          .run(current.rowId, current.generation)
      }
      const row = this.bind(input, now)
      this.db.exec(row ? 'COMMIT' : 'ROLLBACK')
      return row
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  /** The current row steps aside, still live, and the next generation becomes current, in one
   *  transaction. */
  replace(ref: BotWorkRef, input: BotWorkBind, now = Date.now()): BotWorkRow | null {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const demoted =
        this.db
          .prepare(
            `UPDATE bot_work SET current = 0
              WHERE id = ? AND generation = ? AND closed_at IS NULL AND current = 1`
          )
          .run(ref.rowId, ref.generation).changes > 0
      const row = demoted ? this.bind(input, now) : null
      this.db.exec(row ? 'COMMIT' : 'ROLLBACK')
      return row
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  /** Deletes up to `limit` closed rows older than `olderThanMs` before `now`. */
  pruneClosed(
    now = Date.now(),
    olderThanMs = BOT_WORK_CLOSED_RETENTION_MS,
    limit = BOT_WORK_PRUNE_BATCH_LIMIT
  ): number {
    const cappedLimit = Math.max(0, Math.floor(limit))
    if (cappedLimit === 0) {
      return 0
    }
    const cutoff = now - Math.max(0, olderThanMs)
    return Number(
      this.db
        .prepare(
          `DELETE FROM bot_work
            WHERE rowid IN (
              SELECT rowid FROM bot_work
               WHERE closed_at IS NOT NULL AND closed_at < ?
               ORDER BY closed_at ASC
               LIMIT ?
            )`
        )
        .run(cutoff, cappedLimit).changes
    )
  }

  shrinkMemory(): void {
    if (!this.db.isTransaction) {
      try {
        this.db.pragma('shrink_memory')
      } catch {
        // Best-effort release of idle SQLite page cache.
      }
    }
  }
}
