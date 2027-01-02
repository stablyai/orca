// The bot-items.sqlite file as this build opens it: its pragmas, migrations and the indexes older files lack.
import SyncDatabase from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import { REFRESH_PLANNER_STATISTICS_SQL } from '../../sqlite/planner-statistics'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { OWED_ATTACHMENT_COMMENTS } from './bot-item-mail-outbox'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'

/** The file lives in the profile folder, which exists before any runtime reads it. */
export function openBotItemsFile(path: string): {
  db: SyncDatabase
  access: ReturnType<typeof migrateBotItems>
  readerReady: boolean
} {
  const db = new SyncDatabase(path, { timeout: 5000 })
  db.exec(`
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA journal_size_limit = 8388608;
      PRAGMA temp_store = MEMORY;
    `)
  const access = migrateBotItems(db)
  let readerReady = false
  if (access === 'current') {
    readerReady = ensureKeptWaitingAsks(db) && db.pragma('journal_mode', { simple: true }) === 'wal'
    db.exec(`CREATE INDEX IF NOT EXISTS idx_item_events_comment_request
        ON item_events(item_uid, json_extract(data, '$.requestId'))
        WHERE kind = 'commented' AND json_extract(data, '$.requestId') IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_item_events_owed_attachment_comments
        ON item_events(id) WHERE ${OWED_ATTACHMENT_COMMENTS};
        CREATE INDEX IF NOT EXISTS idx_item_events_status_at
        ON item_events(item_uid, created_at) WHERE kind = 'status';
        CREATE INDEX IF NOT EXISTS idx_items_owner_chat
        ON items(owner_bot_id, chat_id)`)
    db.exec(REFRESH_PLANNER_STATISTICS_SQL)
  }
  if (path !== ':memory:') {
    hardenSqliteDatabaseFiles(path)
  }
  return { db, access, readerReady }
}

type OpenBotItemsFileReadOnlyResult =
  | { fallbackToWriter: true }
  | { fallbackToWriter: false; db: SyncDatabase }

/** Read-only WAL probe: refuses missing, non-WAL, or non-current-version files without migrating so the writer initializes them once. */
export function openBotItemsFileReadOnly(path: string): OpenBotItemsFileReadOnlyResult {
  if (path === ':memory:') {
    return { fallbackToWriter: true }
  }
  let db: SyncDatabase | undefined
  try {
    db = new SyncDatabase(path, { readonly: true, fileMustExist: true, timeout: 5000 })
    const mode = String(db.pragma('journal_mode', { simple: true }) ?? '').toLowerCase()
    const version = Number(db.pragma('user_version', { simple: true }) ?? 0)
    if (mode !== 'wal' || version !== BOT_ITEMS_MIGRATIONS.length) {
      db.close()
      return { fallbackToWriter: true }
    }
    return { fallbackToWriter: false, db }
  } catch {
    try {
      db?.close()
    } catch {
      // Ignore close errors after a failed read-only probe.
    }
    return { fallbackToWriter: true }
  }
}
