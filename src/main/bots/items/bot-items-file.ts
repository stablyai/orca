// The bot-items.sqlite file as this build opens it: its pragmas, migrations and the indexes older files lack.
import SyncDatabase from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import { ensureChatOriginIndex } from './bot-item-chat-card-sql'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { OWED_ATTACHMENT_COMMENTS } from './bot-item-mail-outbox'
import { migrateBotItems } from './bot-items-schema'

/** The file lives in the profile folder, which exists before any runtime reads it. */
export function openBotItemsFile(path: string): {
  db: SyncDatabase
  access: ReturnType<typeof migrateBotItems>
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
  if (access === 'current') {
    ensureKeptWaitingAsks(db)
    ensureChatOriginIndex(db)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_item_events_comment_request
        ON item_events(item_uid, json_extract(data, '$.requestId'))
        WHERE kind = 'commented' AND json_extract(data, '$.requestId') IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_item_events_owed_attachment_comments
        ON item_events(id) WHERE ${OWED_ATTACHMENT_COMMENTS};
        CREATE INDEX IF NOT EXISTS idx_item_events_status_at
        ON item_events(item_uid, created_at) WHERE kind = 'status';
        CREATE INDEX IF NOT EXISTS idx_items_owner_chat
        ON items(owner_bot_id, chat_id)`)
    db.exec('PRAGMA analysis_limit = 400; PRAGMA optimize = 0x10002;')
  }
  if (path !== ':memory:') {
    hardenSqliteDatabaseFiles(path)
  }
  return { db, access }
}
