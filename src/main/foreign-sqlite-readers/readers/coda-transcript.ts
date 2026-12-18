import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { errorMessage } from '../../../shared/errors/error-message'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import SyncDatabase from '../../sqlite/sync-database'
import { toolResultOutput } from '../../native-chat/transcript-decoding/transcript-record-blocks'
import type { ReadTranscriptResult } from '../../native-chat/transcript-reader'
import { extractString } from '../../../shared/text/trimmed-string'

/** Coda's assistant rows carry a JSON block array; user rows carry plain text. */
function codaMessageBlocks(role: string, content: string): NativeChatMessage['blocks'] {
  if (role === 'assistant') {
    try {
      const parsed: unknown = JSON.parse(content)
      if (Array.isArray(parsed)) {
        const blocks: NativeChatMessage['blocks'] = []
        for (const block of parsed) {
          const record = asRecord(block)
          if (!record) {
            continue
          }
          if (record.type === 'text' && typeof record.text === 'string') {
            blocks.push({ type: 'text', text: record.text })
          } else if (record.type === 'tool-call' && typeof record.toolName === 'string') {
            const callId = extractString(record.toolCallId)
            blocks.push({
              type: 'tool-call',
              name: record.toolName,
              input: record.args,
              ...(callId ? { callId } : {})
            })
          }
        }
        return blocks
      }
    } catch {
      // Fall through to the plain-text row below.
    }
  }
  return [{ type: 'text', text: content }]
}

function toNativeChatMessage(row: CodaMessageRow): NativeChatMessage | null {
  if (row.role === 'tool') {
    return {
      id: row.id,
      role: 'tool',
      blocks: [{ type: 'tool-result', output: toolResultOutput(row.content) }],
      timestamp: row.created_at,
      transcriptOrder: row.application_position,
      source: 'transcript'
    }
  }
  const blocks = codaMessageBlocks(row.role, row.content)
  if (blocks.length === 0) {
    return null
  }
  return {
    id: row.id,
    role: row.role === 'user' ? 'user' : 'assistant',
    blocks,
    timestamp: row.created_at,
    transcriptOrder: row.application_position,
    source: 'transcript'
  }
}

type CodaMessageRow = {
  id: string
  role: string
  content: string
  created_at: number
  application_position: number
}

/** Narrow one store row; coda's schema names every column this reader selects. */
function toCodaMessageRow(row: Record<string, unknown>): CodaMessageRow | null {
  const id = extractString(row.id)
  const role = extractString(row.role)
  if (!id || !role || typeof row.content !== 'string') {
    return null
  }
  return {
    id,
    role,
    content: row.content,
    created_at: typeof row.created_at === 'number' ? row.created_at : 0,
    application_position:
      typeof row.application_position === 'number' ? row.application_position : 0
  }
}

function readCodaRows(
  db: SyncDatabase,
  sql: string,
  bind: readonly (string | number)[]
): CodaMessageRow[] {
  const rows = db.prepare(sql).all(...bind)
  const narrowed: CodaMessageRow[] = []
  for (const row of rows) {
    const record = asRecord(row)
    const messageRow = record ? toCodaMessageRow(record) : null
    if (messageRow) {
      narrowed.push(messageRow)
    }
  }
  return narrowed
}

/** Open the store read-only; null when coda has never created it. */
function openCodaStore(dbPath: string): SyncDatabase | null {
  try {
    return new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: 3000 })
  } catch (error) {
    // A missing store is retryable (first launch may not have flushed it yet).
    // SyncDatabase throws its own missing-file error that isENOENT does not match.
    if (
      isENOENT(error) ||
      (error instanceof Error && error.message.startsWith('SQLite database does not exist'))
    ) {
      return null
    }
    throw error
  }
}

/** Read one coda session's messages, oldest first, as chat rows. Runs inside the reader worker. */
export function readCodaTranscriptFull(dbPath: string, sessionId: string): ReadTranscriptResult {
  let db: SyncDatabase | null = null
  try {
    db = openCodaStore(dbPath)
    if (!db) {
      return { error: 'Transcript unavailable', notFound: true }
    }
    const rows = readCodaRows(
      db,
      `SELECT id, role, content, created_at, application_position
       FROM messages WHERE session_id = ? ORDER BY application_position ASC, created_at ASC`,
      [sessionId]
    )
    const messages: NativeChatMessage[] = []
    for (const row of rows) {
      const message = toNativeChatMessage(row)
      if (message) {
        messages.push(message)
      }
    }
    return { messages, sourceEmpty: rows.length === 0 }
  } catch (error) {
    return { error: errorMessage(error) }
  } finally {
    db?.close()
  }
}

/** Read the newest `limit` messages of one coda session, oldest first. Runs inside the reader worker. */
export function readCodaTranscriptTail(
  dbPath: string,
  sessionId: string,
  limit: number,
  beforeOffset?: number
): {
  messages: NativeChatMessage[]
  hasMore: boolean
  beforeOffset: number
  notFound?: true
  error?: string
} {
  const boundedLimit = limit > 0 ? limit : 50
  let db: SyncDatabase | null = null
  try {
    db = openCodaStore(dbPath)
    if (!db) {
      return { messages: [], hasMore: false, beforeOffset: 0, notFound: true as const }
    }
    // application_position is coda's canonical display order; created_at only breaks ties.
    const cursorPredicate =
      beforeOffset !== undefined && beforeOffset > 0 ? ' AND application_position < ?' : ''
    const cursorParams = beforeOffset !== undefined && beforeOffset > 0 ? [beforeOffset] : []
    const rows = readCodaRows(
      db,
      `SELECT id, role, content, created_at, application_position
       FROM messages WHERE session_id = ?${cursorPredicate}
       ORDER BY application_position DESC, created_at DESC LIMIT ?`,
      [sessionId, ...cursorParams, boundedLimit]
    )
    const messages: NativeChatMessage[] = []
    for (const row of rows) {
      const message = toNativeChatMessage(row)
      if (message) {
        messages.push(message)
      }
    }
    messages.reverse()
    const oldest = rows.at(-1)
    return {
      messages,
      hasMore: rows.length === boundedLimit,
      beforeOffset: oldest?.application_position ?? 0
    }
  } catch (error) {
    return { messages: [], hasMore: false, beforeOffset: 0, error: errorMessage(error) }
  } finally {
    db?.close()
  }
}
