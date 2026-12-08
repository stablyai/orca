// Local SQLite state for Feishu/Lark: active threads, seen people, and 7-day message_id dedup.
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'

export const LARK_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_INSERTS = 100

export type LarkThreadRecord = {
  appId: string
  threadId: string
  rootMessageId: string
  chatId: string
  botId: string
  createdAt: number
  updatedAt: number
}

export type LarkSeenPerson = {
  appId: string
  openId: string
  name: string
  lastSeenAt: number
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

export class LarkStateStore {
  private readonly db: SyncDatabase
  private insertsSincePrune = 0

  constructor(dbPath: string = ':memory:') {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new SyncDatabase(dbPath)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS lark_threads (
        app_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        root_message_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (app_id, thread_id)
      );
      CREATE INDEX IF NOT EXISTS idx_lark_threads_root
        ON lark_threads (app_id, root_message_id);
      CREATE TABLE IF NOT EXISTS lark_seen_people (
        app_id TEXT NOT NULL,
        open_id TEXT NOT NULL,
        name TEXT NOT NULL,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (app_id, open_id)
      );
      CREATE TABLE IF NOT EXISTS lark_seen_messages (
        app_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        seen_at INTEGER NOT NULL,
        PRIMARY KEY (app_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_lark_seen_messages_time
        ON lark_seen_messages (seen_at);
    `)
  }

  /** Returns true on first sight of `(appId, messageId)`, false on duplicate within 7-day TTL. */
  markMessageSeen(appId: string, messageId: string, now: number = Date.now()): boolean {
    const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
    const existing = this.db
      .prepare('SELECT seen_at FROM lark_seen_messages WHERE app_id = ? AND message_id = ?')
      .get(appId, messageId)
    if (existing && asNumber(existing.seen_at) >= cutoff) {
      return false
    }
    this.db
      .prepare(
        `INSERT INTO lark_seen_messages (app_id, message_id, seen_at)
         VALUES (?, ?, ?)
         ON CONFLICT (app_id, message_id) DO UPDATE SET seen_at = excluded.seen_at`
      )
      .run(appId, messageId, now)
    this.insertsSincePrune += 1
    if (this.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
      this.insertsSincePrune = 0
      this.pruneSeenMessages(now)
    }
    return true
  }

  pruneSeenMessages(now: number = Date.now()): number {
    const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
    const result = this.db.prepare('DELETE FROM lark_seen_messages WHERE seen_at < ?').run(cutoff)
    return Number(result.changes)
  }

  recordSeenPerson(
    appId: string,
    openId: string,
    name: string = '',
    now: number = Date.now()
  ): void {
    this.db
      .prepare(
        `INSERT INTO lark_seen_people (app_id, open_id, name, last_seen_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (app_id, open_id) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE lark_seen_people.name END,
           last_seen_at = excluded.last_seen_at`
      )
      .run(appId, openId, name, now)
  }

  listSeenPeople(appId: string): LarkSeenPerson[] {
    const rows = this.db
      .prepare(
        'SELECT app_id, open_id, name, last_seen_at FROM lark_seen_people WHERE app_id = ? ORDER BY last_seen_at DESC'
      )
      .all(appId)
    return rows.map((row) => ({
      appId: asString(row.app_id),
      openId: asString(row.open_id),
      name: asString(row.name),
      lastSeenAt: asNumber(row.last_seen_at)
    }))
  }

  upsertThread(input: {
    appId: string
    threadId: string
    rootMessageId: string
    chatId: string
    botId: string
    now?: number
  }): void {
    const now = input.now ?? Date.now()
    this.db
      .prepare(
        `INSERT INTO lark_threads (app_id, thread_id, root_message_id, chat_id, bot_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (app_id, thread_id) DO UPDATE SET
           root_message_id = excluded.root_message_id,
           chat_id = excluded.chat_id,
           bot_id = excluded.bot_id,
           updated_at = excluded.updated_at`
      )
      .run(input.appId, input.threadId, input.rootMessageId, input.chatId, input.botId, now, now)
  }

  findThread(
    appId: string,
    lookup: { threadId?: string; rootMessageId?: string }
  ): LarkThreadRecord | null {
    if (lookup.threadId) {
      const byThread = this.db
        .prepare(
          'SELECT app_id, thread_id, root_message_id, chat_id, bot_id, created_at, updated_at FROM lark_threads WHERE app_id = ? AND thread_id = ?'
        )
        .get(appId, lookup.threadId)
      if (byThread) {
        return mapThreadRow(byThread)
      }
    }
    if (lookup.rootMessageId) {
      const byRoot = this.db
        .prepare(
          'SELECT app_id, thread_id, root_message_id, chat_id, bot_id, created_at, updated_at FROM lark_threads WHERE app_id = ? AND root_message_id = ? LIMIT 1'
        )
        .get(appId, lookup.rootMessageId)
      if (byRoot) {
        return mapThreadRow(byRoot)
      }
    }
    return null
  }

  listThreadsForApp(appId: string): LarkThreadRecord[] {
    return this.db
      .prepare(
        'SELECT app_id, thread_id, root_message_id, chat_id, bot_id, created_at, updated_at FROM lark_threads WHERE app_id = ? ORDER BY updated_at DESC'
      )
      .all(appId)
      .map(mapThreadRow)
  }

  purgeApp(appId: string): void {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM lark_threads WHERE app_id = ?').run(appId)
      this.db.prepare('DELETE FROM lark_seen_people WHERE app_id = ?').run(appId)
      this.db.prepare('DELETE FROM lark_seen_messages WHERE app_id = ?').run(appId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }
}

function mapThreadRow(row: Record<string, unknown>): LarkThreadRecord {
  return {
    appId: asString(row.app_id),
    threadId: asString(row.thread_id),
    rootMessageId: asString(row.root_message_id),
    chatId: asString(row.chat_id),
    botId: asString(row.bot_id),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at)
  }
}
