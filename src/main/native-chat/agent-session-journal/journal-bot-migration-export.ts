// Per-bot SQLite export and collision check helpers for agent-session-domain.db.

import type Database from '../../sqlite/sync-database'
import {
  decodeBundleRowsJson,
  encodeBundleRowsJson,
  JOURNAL_BOT_MIGRATION_SESSION_TABLES,
  normalizeBundleRowValue,
  rewriteAttachmentPathsInJsonText,
  type JournalBotMigrationBundle,
  type JournalBotMigrationImportInput,
  type JournalBotMigrationImportResult,
  type JournalBotMigrationRow,
  type JournalBotMigrationTableName
} from './journal-bot-migration-codec'

export {
  decodeBundleRowsJson,
  encodeBundleRowsJson,
  JOURNAL_BOT_MIGRATION_SESSION_TABLES,
  rewriteAttachmentPathsInJsonText,
  type JournalBotMigrationBundle,
  type JournalBotMigrationImportInput,
  type JournalBotMigrationImportResult,
  type JournalBotMigrationRow,
  type JournalBotMigrationTableName
}

const UPLOAD_UUID_PATTERN =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\\/]([^"\\\r\n]+)/gi

export function writableColumns(db: Database.Database, table: string): string[] {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table)
  if (!exists) {
    return []
  }
  const rows = db.prepare(`SELECT name, hidden FROM pragma_table_xinfo('${table}')`).all()
  return rows.filter((row) => Number(row.hidden ?? 0) === 0).map((row) => String(row.name))
}

export function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function collectAttachmentUploadsFromText(text: string, into: Set<string>): void {
  if (!text.toLowerCase().includes('agent-session-attachments')) {
    return
  }
  UPLOAD_UUID_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = UPLOAD_UUID_PATTERN.exec(text)) !== null) {
    into.add(match[1])
  }
}

/** Exports all persistent journal rows, record JSONs, and attachment claim IDs for a bot's sessions. */
export function exportBotJournalMigration(
  db: Database.Database,
  sessionIds: readonly string[],
  sourceAttachmentRoot: string
): JournalBotMigrationBundle {
  const uniqueIds = [...new Set(sessionIds.filter((id) => id.length > 0))]
  if (uniqueIds.length === 0) {
    return { records: [], tables: {}, attachmentUploadIds: [], sourceAttachmentRoot }
  }
  const placeholders = sqlPlaceholders(uniqueIds.length)
  const recordRows = db
    .prepare(
      `SELECT session_id, record_json FROM agent_session_records WHERE session_id IN (${placeholders})`
    )
    .all(...uniqueIds)

  const records = recordRows.map((row) => ({
    sessionId: String(row.session_id),
    recordJson: String(row.record_json)
  }))

  const tables: Partial<Record<JournalBotMigrationTableName, JournalBotMigrationRow[]>> = {}
  const uploads = new Set<string>()

  for (const table of JOURNAL_BOT_MIGRATION_SESSION_TABLES) {
    const cols = writableColumns(db, table)
    if (!cols.includes('session_id')) {
      continue
    }
    const rows = db
      .prepare(`SELECT ${cols.join(', ')} FROM ${table} WHERE session_id IN (${placeholders})`)
      .all(...uniqueIds)
      .map((row) => Object.fromEntries(cols.map((col) => [col, normalizeBundleRowValue(row[col])])))
    if (rows.length > 0) {
      tables[table] = rows
    }
    if (table === 'agent_session_attachment_claims') {
      for (const row of rows) {
        if (typeof row.upload_id === 'string' && row.upload_id.length > 0) {
          uploads.add(row.upload_id)
        }
      }
    }
    if (table === 'journal_items') {
      for (const row of rows) {
        if (typeof row.payload_json === 'string') {
          collectAttachmentUploadsFromText(row.payload_json, uploads)
        }
      }
    }
  }

  return {
    records,
    tables,
    attachmentUploadIds: [...uploads].sort(),
    sourceAttachmentRoot
  }
}

export function checkBotJournalCollisions(
  db: Database.Database,
  sessionIds: readonly string[]
): { collidingChatIds: string[] } {
  const uniqueIds = [...new Set(sessionIds.filter((id) => id.length > 0))]
  if (uniqueIds.length === 0) {
    return { collidingChatIds: [] }
  }
  const placeholders = sqlPlaceholders(uniqueIds.length)
  const existing = new Set<string>()
  for (const table of ['agent_session_records', 'journal_chat_state'] as const) {
    const found = db
      .prepare(`SELECT session_id FROM ${table} WHERE session_id IN (${placeholders})`)
      .all(...uniqueIds)
    for (const row of found) {
      existing.add(String(row.session_id))
    }
  }
  const metaExists = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_session_store_meta'"
    )
    .get()
  if (metaExists) {
    const tombstoneKeys = uniqueIds.map((id) => `chat.deleted:${id}`)
    const tombstones = db
      .prepare(`SELECT key FROM agent_session_store_meta WHERE key IN (${placeholders})`)
      .all(...tombstoneKeys)
    for (const row of tombstones) {
      existing.add(String(row.key).slice('chat.deleted:'.length))
    }
  }
  return { collidingChatIds: uniqueIds.filter((id) => existing.has(id)) }
}
