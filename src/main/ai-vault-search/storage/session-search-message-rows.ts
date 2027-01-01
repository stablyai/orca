import type SyncDatabase from '../../sqlite/sync-database'
import type { TranscriptMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import { identifierShadowText } from './session-search-identifier-split'
import {
  cjkChunkBridge,
  cjkClippedEdges,
  cjkShadowText,
  FOLDED_DIACRITIC,
  combineShadowText
} from './session-search-cjk'
import { SESSION_SEARCH_QUERY_MAX_LENGTH } from '../query/session-search-engine-types'

const CHUNK_TARGET_CHARS = 8000
// Canonical equivalents can use four UTF-16 units for one query unit.
const CJK_CHUNK_OVERLAP = 4 * SESSION_SEARCH_QUERY_MAX_LENGTH

const TOKEN_BOUNDARY = /[^\p{L}\p{N}\p{Co}_.\-/+\uD800-\uDFFF]/u

function lastTokenBoundaryEnd(text: string, floor: number, end: number): number {
  for (let at = end - 1; at >= floor; at--) {
    if (TOKEN_BOUNDARY.test(text[at]!) && !FOLDED_DIACRITIC.test(text[at]!)) {
      return at + 1
    }
  }
  return -1
}

/** Prefer token boundaries; phrases spanning separate FTS rows cannot match. */
function* textChunks(text: string): Generator<{ text: string; cjkEdges?: number }> {
  if (text.length <= CHUNK_TARGET_CHARS) {
    yield { text }
    return
  }
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_TARGET_CHARS)
    let bridge: string | undefined
    if (end < text.length) {
      // Search only the latter half to avoid tiny chunks; hard-cut if no boundary exists there.
      const split = lastTokenBoundaryEnd(text, start + CHUNK_TARGET_CHARS / 2, end)
      if (split > start) {
        end = split
      }
      if (split <= start || /\p{M}/u.test(text[end - 1]!)) {
        bridge = cjkChunkBridge(text, end, CJK_CHUNK_OVERLAP)
      }
    }
    yield { text: text.slice(start, end), cjkEdges: cjkClippedEdges(text, start, end) }
    // A separate bridge preserves later primary cut points and their existing matches.
    if (bridge !== undefined) {
      yield { text: bridge }
    }
    start = end
  }
}

/** Chunk conversation text for FTS ranking; tool output is not indexed. */
export function* searchMessageRows(
  messages: Iterable<TranscriptMessage>
): Generator<TranscriptMessage> {
  for (const message of messages) {
    if (message.role === 'tool') {
      continue
    }
    for (const chunk of textChunks(message.text)) {
      yield { ...message, ...chunk }
    }
  }
}

type InsertMessageStatements = {
  insertMessage: ReturnType<SyncDatabase['prepare']>
  markIndexed: ReturnType<SyncDatabase['prepare']>
  insertFts: ReturnType<SyncDatabase['prepare']>
}

type DeleteMessageStatements = {
  deleteMessages: ReturnType<SyncDatabase['prepare']>
  deleteFts: ReturnType<SyncDatabase['prepare']>
}

// Reuse compiled sqlite3_stmt handles per database to avoid native statement churn across thousands of indexed messages.
const insertStatementsByDb = new WeakMap<SyncDatabase, InsertMessageStatements>()
const deleteStatementsByDb = new WeakMap<SyncDatabase, DeleteMessageStatements>()

// Bounds memory when a spilled transcript commits at once; FTS5 also flushes itself every 1 MiB.
const INSERT_GROUP_CHARS = 1024 * 1024

function* insertGroups(
  messages: Iterable<TranscriptMessage & { cjkEdges?: number }>
): Generator<(TranscriptMessage & { cjkEdges?: number })[]> {
  let group: (TranscriptMessage & { cjkEdges?: number })[] = []
  let characters = 0
  for (const message of messages) {
    group.push(message)
    // Same allowance per row as the staging budget: 256 bytes at two bytes a character.
    characters += message.text.length + 128
    if (characters >= INSERT_GROUP_CHARS) {
      yield group
      group = []
      characters = 0
    }
  }
  yield group
}

/** Insert metadata and FTS content together in the caller’s transaction; return the row count. */
export function insertSearchMessages(
  db: SyncDatabase,
  sessionId: number,
  messages: Iterable<TranscriptMessage & { cjkEdges?: number }>
): number {
  let stmts = insertStatementsByDb.get(db)
  if (!stmts) {
    stmts = {
      insertMessage: db.prepare(
        'INSERT INTO messages(session_row_id, role, ts, text_truncated) VALUES (?, ?, ?, ?)'
      ),
      markIndexed: db.prepare('DELETE FROM cjk_unchecked_messages WHERE id = ?'),
      insertFts: db.prepare(
        'INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers) VALUES (?,?,?,?,?)'
      )
    }
    insertStatementsByDb.set(db, stmts)
  }
  const { insertMessage, markIndexed, insertFts } = stmts
  let inserted = 0
  // Triggers on messages open a savepoint per statement, and each savepoint makes FTS5 write out its
  // pending rows. So change every messages row before the first FTS row, here and in the deletes.
  for (const group of insertGroups(messages)) {
    const ids = group.map((message) => {
      const id = insertMessage.run(
        sessionId,
        message.role,
        message.timestamp,
        message.textTruncated ? 1 : 0
      ).lastInsertRowid
      markIndexed.run(id)
      return id
    })
    for (const [index, { role, text, cjkEdges }] of group.entries()) {
      // Tool output never emits CJK tokens into identifiers, so conversation scope stays isolated.
      const cjk = role === 'tool' ? '' : cjkShadowText(text, cjkEdges)
      insertFts.run(
        ids[index],
        role === 'user' ? text : '',
        role === 'assistant' ? text : '',
        role === 'tool' ? text : '',
        combineShadowText(identifierShadowText(text), cjk)
      )
    }
    inserted += group.length
  }
  return inserted
}

/** Delete matching metadata and FTS rows in the caller’s transaction; limit retention work per step. */
export function deleteSearchMessages(db: SyncDatabase, sessionId: number, limit = -1): number {
  let stmts = deleteStatementsByDb.get(db)
  if (!stmts) {
    stmts = {
      deleteMessages: db.prepare(
        'DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE session_row_id = ? LIMIT ?) RETURNING id'
      ),
      deleteFts: db.prepare('DELETE FROM messages_fts WHERE rowid = ?')
    }
    deleteStatementsByDb.set(db, stmts)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING id reads the integer primary key of each removed message.
  const ids = stmts.deleteMessages.all(sessionId, limit) as { id: number }[]
  for (const { id } of ids) {
    stmts.deleteFts.run(id)
  }
  return ids.length
}
