// Bot-scoped SQLite export and shared column/row helpers for bot-items.sqlite.

import type SyncDatabase from '../../sqlite/sync-database'
import { hasKeptWaitingAsks } from '../bot-item-waiting-ask-keep'

export type RawSqliteRow = Record<string, string | number | null>

export type BotItemsMigrationBundle = {
  items: RawSqliteRow[]
  itemLinks: RawSqliteRow[]
  itemEvents: RawSqliteRow[]
  itemWaitingAsks: RawSqliteRow[]
  prWatches: RawSqliteRow[]
  attachmentUploadIds: string[]
  sourceAttachmentRoot: string
}

const UPLOAD_UUID_PATTERN =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\\/]([^"\\\r\n]+)/gi

export function normalizeSqliteRow(
  raw: Record<string, unknown>,
  cols: readonly string[]
): RawSqliteRow {
  return Object.fromEntries(
    cols.map((col) => {
      const value = raw[col]
      if (value === null || value === undefined) {
        return [col, null]
      }
      if (typeof value === 'bigint') {
        return [col, Number(value)]
      }
      return [col, typeof value === 'number' || typeof value === 'string' ? value : String(value)]
    })
  )
}

export function tableColumns(db: SyncDatabase, table: string): string[] {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table)
  if (!exists) {
    return []
  }
  return db
    .prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map((row) => String(row.name))
}

function collectUploadsFromValue(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    collectUploadsFromJsonText(value, into)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectUploadsFromValue(item, into)
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      collectUploadsFromValue(entry, into)
    }
  }
}

function collectUploadsFromJsonText(text: string, into: Set<string>): void {
  if (!text.toLowerCase().includes('agent-session-attachments')) {
    return
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'string') {
      collectUploadsFromValue(parsed, into)
      return
    }
  } catch {
    // Fall through to raw regex scan below.
  }
  UPLOAD_UUID_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = UPLOAD_UUID_PATTERN.exec(text)) !== null) {
    into.add(match[1])
  }
}

export function rewriteJsonRecordRefs(
  jsonText: string,
  input: {
    sourceBotId: string
    destinationBotId: string
    chatIdMap: Readonly<Record<string, string>>
    sourceAttachmentRoot: string
    destinationAttachmentRoot: string
    rewriteAttachments: (raw: string, srcRoot: string, destRoot: string) => string
  }
): string {
  const attachmentRewritten = input.rewriteAttachments(
    jsonText,
    input.sourceAttachmentRoot,
    input.destinationAttachmentRoot
  )
  try {
    const raw: unknown = JSON.parse(attachmentRewritten)
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return attachmentRewritten
    }
    const parsed = Object.fromEntries(Object.entries(raw))
    let changed = attachmentRewritten !== jsonText
    for (const key of ['askedInConversation', 'chatId'] as const) {
      const val = parsed[key]
      if (typeof val === 'string' && input.chatIdMap[val]) {
        parsed[key] = input.chatIdMap[val]
        changed = true
      }
    }
    for (const key of ['botId', 'from', 'to'] as const) {
      if (parsed[key] === input.sourceBotId) {
        parsed[key] = input.destinationBotId
        changed = true
      }
    }
    if (
      typeof parsed.chatQuestion === 'object' &&
      parsed.chatQuestion !== null &&
      !Array.isArray(parsed.chatQuestion) &&
      'sessionId' in parsed.chatQuestion &&
      typeof parsed.chatQuestion.sessionId === 'string' &&
      input.chatIdMap[parsed.chatQuestion.sessionId]
    ) {
      parsed.chatQuestion = {
        ...parsed.chatQuestion,
        sessionId: input.chatIdMap[parsed.chatQuestion.sessionId]
      }
      changed = true
    }
    if (Array.isArray(parsed.chatQuestions)) {
      let qChanged = false
      const mapped = parsed.chatQuestions.map((q) => {
        if (
          typeof q === 'object' &&
          q !== null &&
          'sessionId' in q &&
          typeof q.sessionId === 'string' &&
          input.chatIdMap[q.sessionId]
        ) {
          qChanged = true
          return { ...q, sessionId: input.chatIdMap[q.sessionId] }
        }
        return q
      })
      if (qChanged) {
        parsed.chatQuestions = mapped
        changed = true
      }
    }
    return changed ? JSON.stringify(parsed) : attachmentRewritten
  } catch {
    return attachmentRewritten
  }
}

export function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

export function exportBotItemsMigrationData(
  db: SyncDatabase,
  botId: string,
  sourceAttachmentRoot: string
): BotItemsMigrationBundle {
  const itemCols = tableColumns(db, 'items')
  const items = itemCols.length
    ? db
        .prepare('SELECT * FROM items WHERE owner_bot_id = ? ORDER BY number ASC, created_at ASC')
        .all(botId)
        .map((row) => normalizeSqliteRow(row, itemCols))
    : []

  const uids = items.map((row) => String(row.uid))
  if (uids.length === 0) {
    const watchCols = tableColumns(db, 'bot_pr_watches')
    const prWatches = watchCols.length
      ? db
          .prepare('SELECT * FROM bot_pr_watches WHERE bot_id = ?')
          .all(botId)
          .map((row) => normalizeSqliteRow(row, watchCols))
      : []
    return {
      items: [],
      itemLinks: [],
      itemEvents: [],
      itemWaitingAsks: [],
      prWatches,
      attachmentUploadIds: [],
      sourceAttachmentRoot
    }
  }

  const linkCols = tableColumns(db, 'item_links')
  const eventCols = tableColumns(db, 'item_events')
  const askCols = hasKeptWaitingAsks(db) ? tableColumns(db, 'item_waiting_asks') : []
  const watchCols = tableColumns(db, 'bot_pr_watches')
  const placeholders = sqlPlaceholders(uids.length)

  const itemLinks = linkCols.length
    ? db
        .prepare(`SELECT * FROM item_links WHERE item_uid IN (${placeholders})`)
        .all(...uids)
        .map((row) => normalizeSqliteRow(row, linkCols))
    : []

  const itemEvents = eventCols.length
    ? db
        .prepare(`SELECT * FROM item_events WHERE item_uid IN (${placeholders}) ORDER BY id ASC`)
        .all(...uids)
        .map((row) => normalizeSqliteRow(row, eventCols))
    : []

  const itemWaitingAsks = askCols.length
    ? db
        .prepare(`SELECT * FROM item_waiting_asks WHERE item_uid IN (${placeholders})`)
        .all(...uids)
        .map((row) => normalizeSqliteRow(row, askCols))
    : []

  const prWatches = watchCols.length
    ? db
        .prepare('SELECT * FROM bot_pr_watches WHERE bot_id = ?')
        .all(botId)
        .map((row) => normalizeSqliteRow(row, watchCols))
    : []

  const uploads = new Set<string>()
  for (const eventRow of itemEvents) {
    if (typeof eventRow.data === 'string') {
      collectUploadsFromJsonText(eventRow.data, uploads)
    }
  }

  return {
    items,
    itemLinks,
    itemEvents,
    itemWaitingAsks,
    prWatches,
    attachmentUploadIds: [...uploads].sort(),
    sourceAttachmentRoot
  }
}
