import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { REPLAY, SUMMARY_TEXT } from '../../ai-vault/scanners/hermes/hermes-state-db-messages'
import type { HermesSchema } from '../../ai-vault/scanners/hermes/hermes-state-db-schema'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteStatement } from '../../sqlite/sqlite-statement'
import type {
  HermesSubagentMessageDelta,
  HermesSubagentToolCallDelta
} from '../hermes-subagents-result'

const MAX_MESSAGES_PER_CHILD = 64
const MESSAGE_TEXT_LIMIT = 16 * 1024
const TOOL_CALLS_SQL_LIMIT = 2 * 1024 * 1024
const TOOL_INPUT_LIMIT = 8 * 1024
const FALLBACK_LABEL_LIMIT = 120
const CONTENT_JSON_PREFIX = '\u0000json:'

const MULTIMODAL_CHECK = `substr(CAST(m.content AS BLOB), 1, 6) = x'006a736f6e3a'`
const MULTIMODAL_PARTS = 'CAST(substr(CAST(m.content AS BLOB), 7) AS TEXT)'
const MULTIMODAL_STRIPPED = `char(0) || 'json:' || (SELECT json_group_array(CASE WHEN p.type = 'object' AND json_extract(p.value, '$.type') = 'image_url' THEN json_object('type', 'image_url') ELSE p.value END) FROM json_each(${MULTIMODAL_PARTS}) p)`
const MULTIMODAL_ARRAY = `CASE WHEN ${MULTIMODAL_CHECK} AND json_valid(${MULTIMODAL_PARTS}) THEN json_type(${MULTIMODAL_PARTS}) = 'array' ELSE 0 END`
const MAX_OVERSIZED_TOOL_CALLS = 64
const MAX_OVERSIZED_TOOL_ID_LENGTH = 256
const MAX_OVERSIZED_TOOL_NAME_LENGTH = 256
// A terminal result's exit code can follow more output than we read. Check
// the whole JSON envelope here and decoded text blocks in looksLikeToolError.
const SQL_TOOL_ERROR = `CASE WHEN m.role = 'tool' AND json_valid(m.content) AND json_type(m.content) = 'object' AND (
  json_type(m.content, '$.success') = 'false'
  OR json_type(m.content, '$.ok') = 'false'
  OR (json_type(m.content, '$.error') = 'text' AND length(json_extract(m.content, '$.error')) > 0)
  OR (json_type(m.content, '$.exit_code') = 'integer' AND json_extract(m.content, '$.exit_code') != 0)
  OR (json_type(m.content, '$.exit_code') IS NULL AND json_type(m.content, '$.returncode') = 'integer'
      AND json_extract(m.content, '$.returncode') != 0)
) THEN 1 ELSE 0 END`
const SQL_BOUNDED_OBJECT_ARGS = `(SELECT json_group_object(a.key, CASE WHEN a.type = 'text' THEN substr(a.value, 1, 2048) WHEN a.type = 'true' THEN json('true') WHEN a.type = 'false' THEN json('false') WHEN a.type IN ('integer', 'real', 'null') THEN a.value ELSE substr(a.value, 1, 1024) END) FROM (SELECT key, value, type FROM json_each(tc.value, '$.function.arguments') WHERE length(key) <= 128 LIMIT 16) a)`
const SQL_BOUNDED_TOOL_CALLS = `(SELECT json_group_array(json_object('id', CASE WHEN json_type(tc.value, '$.id') = 'text' AND length(json_extract(tc.value, '$.id')) <= ${MAX_OVERSIZED_TOOL_ID_LENGTH} THEN json_extract(tc.value, '$.id') ELSE NULL END, 'function', json_object('name', CASE WHEN json_type(tc.value, '$.function.name') = 'text' THEN substr(json_extract(tc.value, '$.function.name'), 1, ${MAX_OVERSIZED_TOOL_NAME_LENGTH}) ELSE NULL END, 'arguments', CASE WHEN json_type(tc.value, '$.function.arguments') = 'text' THEN substr(json_extract(tc.value, '$.function.arguments'), 1, ${TOOL_INPUT_LIMIT}) WHEN json_type(tc.value, '$.function.arguments') = 'true' THEN json('true') WHEN json_type(tc.value, '$.function.arguments') = 'false' THEN json('false') WHEN json_type(tc.value, '$.function.arguments') IN ('integer', 'real') THEN json_extract(tc.value, '$.function.arguments') WHEN json_type(tc.value, '$.function.arguments') = 'object' THEN json(${SQL_BOUNDED_OBJECT_ARGS}) ELSE NULL END))) FROM (SELECT value FROM json_each(m.tool_calls) WHERE type = 'object' LIMIT ${MAX_OVERSIZED_TOOL_CALLS}) tc)`

type ChildMessageRow = {
  id: number
  session_id: string
  role: string
  message_uid: string | null
  content: string | null
  handoff: number | null
  tool_calls: string | null
  tool_call_id: string | null
  tool_error: number
  reasoning: string | null
}

function decodedContent(content: string | null): unknown {
  if (!content?.startsWith(CONTENT_JSON_PREFIX)) {
    return content
  }
  try {
    return JSON.parse(content.slice(CONTENT_JSON_PREFIX.length))
  } catch {
    return content
  }
}

function extractText(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item)
    } else {
      const record = asRecord(item)
      if (record?.type === 'text' && typeof record.text === 'string') {
        parts.push(record.text)
      }
    }
  }
  return parts.join('\n')
}

function boundToolInput(rawArgs: unknown): unknown {
  if (typeof rawArgs === 'string') {
    if (rawArgs.length <= TOOL_INPUT_LIMIT) {
      return parseJsonObject(rawArgs) ?? rawArgs
    }
    const parsed = parseJsonObject(rawArgs)
    if (!parsed) {
      return sliceAtCodeUnitLimit(rawArgs, TOOL_INPUT_LIMIT)
    }
    return boundObjectValues(parsed)
  }
  const record = asRecord(rawArgs)
  if (record) {
    return boundObjectValues(record)
  }
  if (
    rawArgs === null ||
    rawArgs === undefined ||
    typeof rawArgs === 'number' ||
    typeof rawArgs === 'boolean'
  ) {
    return rawArgs
  }
  const serialized = JSON.stringify(rawArgs) ?? ''
  return serialized.length <= TOOL_INPUT_LIMIT
    ? rawArgs
    : sliceAtCodeUnitLimit(serialized, TOOL_INPUT_LIMIT)
}

function boundObjectValues(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let budget = TOOL_INPUT_LIMIT
  for (const [key, value] of Object.entries(record)) {
    if (budget <= 0) {
      break
    }
    if (typeof value === 'string') {
      const clipped = sliceAtCodeUnitLimit(value, Math.min(budget, 2048))
      out[key] = clipped
      budget -= clipped.length
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      out[key] = value
      budget -= 16
    } else {
      const serialized = JSON.stringify(value) ?? ''
      if (serialized.length <= Math.min(budget, 1024)) {
        out[key] = value
        budget -= serialized.length
      } else {
        const clipped = sliceAtCodeUnitLimit(serialized, Math.min(budget, 1024))
        out[key] = clipped
        budget -= clipped.length
      }
    }
  }
  return out
}

function parseToolCalls(raw: string | null, rowId: number): HermesSubagentToolCallDelta[] {
  if (!raw) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const calls: HermesSubagentToolCallDelta[] = []
  parsed.forEach((item, index) => {
    const record = asRecord(item)
    const fn = asRecord(record?.function)
    if (typeof fn?.name !== 'string' || !fn.name) {
      return
    }
    const id =
      typeof record?.id === 'string' && record.id ? record.id : `hermes-call-${rowId}-${index}`
    calls.push({ id, name: fn.name, input: boundToolInput(fn.arguments) })
  })
  return calls
}

function looksLikeToolError(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) {
    return false
  }
  const parsed = parseJsonObject(trimmed)
  if (!parsed) {
    return false
  }
  // Hermes ACP falls back to returncode only when exit_code is absent.
  const exitCode = 'exit_code' in parsed ? parsed.exit_code : parsed.returncode
  return (
    parsed.success === false ||
    parsed.ok === false ||
    (typeof parsed.error === 'string' && parsed.error.length > 0) ||
    (Number.isInteger(exitCode) && exitCode !== 0)
  )
}

function messageSelectSql(schema: HermesSchema): string {
  const has = (col: string) => schema.messages.has(col)
  const reasoningCols = ['reasoning_content', 'reasoning'].filter(has).map((c) => `m.${c}`)
  const reasoning =
    reasoningCols.length > 1
      ? `COALESCE(${reasoningCols.join(', ')})`
      : (reasoningCols[0] ?? 'NULL')
  // A child handoff can share a row with real text or a tool call. Strip
  // its summary before clipping, and still advance the cursor for the row.
  const handoff = has('_compressed_summary')
    ? "m.role = 'assistant' AND m._compressed_summary = 1"
    : '0'
  const toolCallsCol = has('tool_calls')
    ? `CASE WHEN length(CAST(m.tool_calls AS BLOB)) <= ${TOOL_CALLS_SQL_LIMIT} THEN m.tool_calls WHEN json_valid(m.tool_calls) AND json_type(m.tool_calls) = 'array' THEN ${SQL_BOUNDED_TOOL_CALLS} ELSE NULL END AS tool_calls`
    : 'NULL AS tool_calls'
  return [
    'm.id',
    'm.session_id',
    'm.role',
    has('message_uid')
      ? `CASE WHEN m.role = 'assistant' AND typeof(m.message_uid) = 'text'
          AND length(CAST(m.message_uid AS BLOB)) <= ${MAX_OVERSIZED_TOOL_ID_LENGTH}
        THEN m.message_uid END AS message_uid`
      : 'NULL AS message_uid',
    `(${handoff}) AS handoff`,
    `CASE WHEN ${MULTIMODAL_ARRAY} THEN ${MULTIMODAL_STRIPPED} ELSE substr(CASE WHEN ${handoff} THEN ${SUMMARY_TEXT} ELSE m.content END, 1, ${MESSAGE_TEXT_LIMIT}) END AS content`,
    toolCallsCol,
    has('tool_call_id') ? 'm.tool_call_id' : 'NULL AS tool_call_id',
    `${SQL_TOOL_ERROR} AS tool_error`,
    reasoningCols.length > 0
      ? `substr(${reasoning}, 1, ${MESSAGE_TEXT_LIMIT}) AS reasoning`
      : 'NULL AS reasoning'
  ].join(', ')
}

export function fallbackLabelFromUserText(text: string | undefined): string | undefined {
  if (!text) {
    return undefined
  }
  const line = text
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0 && !entry.startsWith('[Image attached'))
  if (!line) {
    return undefined
  }
  return line.length > FALLBACK_LABEL_LIMIT
    ? `${sliceAtCodeUnitLimit(line, FALLBACK_LABEL_LIMIT - 1)}\u2026`
    : line
}

export function prepareMaxMessageCursorQuery(db: SyncDatabase): SqliteStatement {
  return db.prepare('SELECT MAX(id) AS max_id FROM messages WHERE session_id = ?')
}

export function readMaxMessageCursors(
  stmt: SqliteStatement,
  segmentIds: readonly string[]
): Record<string, number> {
  const cursors: Record<string, number> = {}
  for (const id of segmentIds) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects max_id.
    const row = stmt.get(id) as { max_id?: number | null } | undefined
    cursors[id] = typeof row?.max_id === 'number' && row.max_id > 0 ? row.max_id : 0
  }
  return cursors
}

export function prepareHermesChildMessageQuery(
  db: SyncDatabase,
  schema: HermesSchema
): SqliteStatement {
  const select = messageSelectSql(schema)
  // Retain compacted archived entries (active=0, compacted=1); only active=0, compacted=0 are removed.
  const visibilityFilter = schema.messages.has('active')
    ? schema.messages.has('compacted')
      ? 'AND (m.active = 1 OR m.compacted = 1)'
      : 'AND m.active = 1'
    : ''
  return db.prepare(
    `SELECT ${select} FROM messages m
     WHERE m.session_id = ? AND m.id > ? AND m.role IN ('user', 'assistant', 'tool') ${visibilityFilter}
     ORDER BY m.id ASC LIMIT ?`
  )
}

export function readHermesChildMessages(
  stmt: SqliteStatement,
  segmentIds: readonly string[],
  cursors: Readonly<Record<string, number>>
): {
  messages: HermesSubagentMessageDelta[]
  nextCursors: Record<string, number>
  hasMoreMessages: boolean
  firstUserText?: string
} {
  const messages: HermesSubagentMessageDelta[] = []
  const nextCursors: Record<string, number> = {}
  let hasMoreMessages = false
  let firstUserText: string | undefined
  let remaining = MAX_MESSAGES_PER_CHILD

  for (const segmentId of segmentIds) {
    const startCursor = Math.max(0, Math.trunc(cursors[segmentId] ?? 0))
    nextCursors[segmentId] = startCursor
    if (remaining <= 0) {
      if (stmt.all(segmentId, startCursor, 1).length > 0) {
        hasMoreMessages = true
      }
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: messageSelectSql projects ChildMessageRow.
    const rows = stmt.all(segmentId, startCursor, remaining + 1) as ChildMessageRow[]
    if (rows.length > remaining) {
      hasMoreMessages = true
      rows.length = remaining
    }
    remaining -= rows.length
    for (const row of rows) {
      nextCursors[segmentId] = row.id
      const role = row.role
      if (role !== 'user' && role !== 'assistant' && role !== 'tool') {
        continue
      }
      const fullText = extractText(decodedContent(row.content))
      const text = sliceAtCodeUnitLimit(fullText, MESSAGE_TEXT_LIMIT)
      if (role === 'user') {
        if (!firstUserText && text.trim()) {
          firstUserText = text.trim()
        }
        messages.push({ id: row.id, segmentId, role, ...(text ? { text } : {}) })
        continue
      }
      if (role === 'tool') {
        const isError = row.tool_error === 1 || looksLikeToolError(fullText)
        messages.push({
          id: row.id,
          segmentId,
          role,
          ...(text ? { text } : {}),
          ...(row.tool_call_id ? { toolCallId: row.tool_call_id } : {}),
          ...(isError ? { toolError: true } : {})
        })
        continue
      }
      const reasoning = row.reasoning?.trim()
        ? sliceAtCodeUnitLimit(row.reasoning, MESSAGE_TEXT_LIMIT)
        : undefined
      const toolCalls = parseToolCalls(row.tool_calls, row.id)
      messages.push({
        id: row.id,
        segmentId,
        role,
        ...(text.trim() && !(row.handoff && text.startsWith(REPLAY)) ? { text } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(toolCalls.length > 0 && row.message_uid ? { messageUid: row.message_uid } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })
    }
  }
  return { messages, nextCursors, hasMoreMessages, ...(firstUserText ? { firstUserText } : {}) }
}
