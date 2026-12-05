// Coda persists chat content in its SQLite store (~/.coda/coda.db), not in the
// session JSONs the AI Vault scanner reads (those keep title/cwd only). The chat
// view therefore reads the store read-only, like OpenCode's SQLite reader does.

import { join } from 'node:path'
import { homedir } from 'node:os'
import SyncDatabase from '../../../sqlite/sync-database'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { ReadTranscriptResult } from '../../transcript-reader'
import { toolResultOutput } from '../../transcript-decoding/transcript-record-blocks'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'

/** The store path coda writes; CODA_HOME relocates the whole home. */
export function codaTranscriptDatabasePath(): string {
  return join(process.env.CODA_HOME?.trim() || join(homedir(), '.coda'), 'coda.db')
}

/** Open the store read-only; null when coda has never created it. */
function openCodaStore(dbPath: string): SyncDatabase | null {
  try {
    return new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: 3000 })
  } catch (error) {
    // A missing store is retryable (first launch may not have flushed it yet).
    if (isENOENT(error)) {
      return null
    }
    throw error
  }
}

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

function toNativeChatMessage(row: {
  id: string
  role: string
  content: string
  created_at: number
}): NativeChatMessage | null {
  if (row.role === 'tool') {
    return {
      id: row.id,
      role: 'tool',
      blocks: [{ type: 'tool-result', output: toolResultOutput(row.content) }],
      timestamp: row.created_at,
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
  bind: readonly (string | number)[],
  signal?: AbortSignal
): CodaMessageRow[] {
  const rows = db.prepare(sql).all(...bind)
  const narrowed: CodaMessageRow[] = []
  for (const row of rows) {
    signal?.throwIfAborted()
    const record = asRecord(row)
    const messageRow = record ? toCodaMessageRow(record) : null
    if (messageRow) {
      narrowed.push(messageRow)
    }
  }
  return narrowed
}

/** Read one coda session's messages, oldest first, as chat rows. */
export async function readCodaNativeChatTranscriptFull(
  sessionId: string,
  signal?: AbortSignal
): Promise<ReadTranscriptResult> {
  signal?.throwIfAborted()
  let db: SyncDatabase | null = null
  try {
    db = openCodaStore(codaTranscriptDatabasePath())
    if (!db) {
      return { error: 'Transcript unavailable', notFound: true }
    }
    const rows = readCodaRows(
      db,
      `SELECT id, role, content, created_at, application_position
       FROM messages WHERE session_id = ? ORDER BY application_position ASC, created_at ASC`,
      [sessionId],
      signal
    )
    const messages: NativeChatMessage[] = []
    for (const row of rows) {
      signal?.throwIfAborted()
      const message = toNativeChatMessage(row)
      if (message) {
        messages.push(message)
      }
    }
    return { messages, sourceEmpty: rows.length === 0 }
  } catch (error) {
    signal?.throwIfAborted()
    return { error: errorMessage(error) }
  } finally {
    db?.close()
    // Yield once so a burst of reads cannot starve the main thread.
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** Read the newest `limit` messages of one coda session, oldest first. */
export async function readCodaNativeChatTranscriptTail(
  args: { sessionId: string; limit: number; beforeOffset?: number },
  signal?: AbortSignal
): Promise<
  | { messages: NativeChatMessage[]; hasMore: boolean; beforeOffset: number }
  | { error: string; notFound?: true }
> {
  signal?.throwIfAborted()
  const limit = args.limit > 0 ? args.limit : 50
  let db: SyncDatabase | null = null
  try {
    db = openCodaStore(codaTranscriptDatabasePath())
    if (!db) {
      return { error: 'Transcript unavailable', notFound: true }
    }
    // application_position is coda's canonical display order; created_at only breaks ties.
    const rows = readCodaRows(
      db,
      `SELECT id, role, content, created_at, application_position
       FROM messages WHERE session_id = ?
       ORDER BY application_position DESC, created_at DESC LIMIT ?`,
      [args.sessionId, limit],
      signal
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
    const hasMore = rows.length === limit
    return {
      messages,
      hasMore,
      beforeOffset: oldest?.application_position ?? 0
    }
  } catch (error) {
    signal?.throwIfAborted()
    return { error: errorMessage(error) }
  } finally {
    db?.close()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
