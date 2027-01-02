import {
  DSH_SNAPSHOT_LIMIT,
  isDshTodoWriteName
} from '#shared/agent-session/journal/agent-session-journal-task-list'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { ACP_TASK_LIST_PLAN_PROVIDERS } from '#shared/native-chat/input/task-lists/native-chat-task-list-frames'
import type { JournalContinuedPayload } from './journal-reads'

// Rows under this size carry their whole text; a larger tool output or patch streams in byte chunks.
export const CONTINUED_ROW_BYTES = 64 * 1024
export const CONTINUED_TEXT_BYTES = 32 * 1024
// Byte slices pass NUL; a character cut at either edge only blurs the summary's excerpt.
export const EXCERPT_BYTES = 8 * 1024

// No hand-off reads an edit's hunks, so they must not use up its budget or get the call clipped.
const withoutEditPatch = (sql: string): string =>
  `(SELECT ${sql} FROM (SELECT CASE WHEN kind='tool-call' AND instr(payload_json,'"editPatch"')
    THEN json_remove(payload_json,'$.body.editPatch') ELSE payload_json END AS payload_json LIMIT 1))`

const EXPORT_CONTINUED_BRANCHES = (['output', 'patch'] as const)
  .map(
    (field) => `WHEN octet_length(${field})>${CONTINUED_TEXT_BYTES}
      THEN json_set(p,'$.body.${field}.head',
        CAST(substr(CAST(${field} AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
          CAST(substr(CAST(${field} AS BLOB),-${EXCERPT_BYTES}) AS TEXT),
        '$.body.${field}.continued',octet_length(${field}))`
  )
  .join(' ')

const CLIP_TOOL_INPUT = `WHEN json_extract(p,'$.body.kind')='tool-call'
    AND octet_length(json_extract(p,'$.body.input'))>${CONTINUED_TEXT_BYTES}
  THEN json_set(p,'$.body.input',
    CAST(substr(CAST(json_extract(p,'$.body.input') AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
      CAST(substr(CAST(json_extract(p,'$.body.input') AS BLOB),-${EXCERPT_BYTES}) AS TEXT))`

const CLIP_MESSAGE_BLOCKS = `WHEN json_extract(p,'$.body.kind')='message'
    AND json_type(p,'$.body.blocks')='array'
    AND EXISTS(SELECT 1 FROM json_each(p,'$.body.blocks')
      WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES})
  THEN (SELECT json_set(p,'$.body.blocks',coalesce(json_group_array(json(block)),json('[]')))
    FROM (SELECT CASE
      WHEN json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES}
      THEN json_set(value,'$.text',
        CAST(substr(CAST(json_extract(value,'$.text') AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
          CAST(substr(CAST(json_extract(value,'$.text') AS BLOB),-${EXCERPT_BYTES}) AS TEXT))
      ELSE json(value)
    END AS block
    FROM json_each(p,'$.body.blocks')
    ORDER BY CAST(key AS INTEGER)))`

/**
 * Built in SQLite, so neither the reader nor main holds a large text: a continued field keeps only
 * its start and end as an excerpt for the short hand-off summary, and is marked continued. The
 * subquery isn't flattened, so each text is extracted once.
 */
const exportPayloadSql = (clipBoundedFields: boolean): string =>
  `CASE WHEN octet_length(payload_json)<=${CONTINUED_ROW_BYTES} THEN payload_json
  ELSE ${
    clipBoundedFields
      ? `(SELECT CASE ${CLIP_TOOL_INPUT} ${CLIP_MESSAGE_BLOCKS} ELSE p END
          FROM (SELECT CASE ${EXPORT_CONTINUED_BRANCHES} ELSE p END AS p
            FROM (SELECT payload_json AS p,
              json_extract(payload_json,'$.body.output.head') AS output,
              json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1) LIMIT 1))`
      : `(SELECT CASE ${EXPORT_CONTINUED_BRANCHES} ELSE p END
          FROM (SELECT payload_json AS p,
            json_extract(payload_json,'$.body.output.head') AS output,
            json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1))`
  } END`

export const EXPORT_PAYLOAD = withoutEditPatch(exportPayloadSql(false))
export const EXPORT_BOUNDED_PAYLOAD = withoutEditPatch(exportPayloadSql(true))
export const ITEM_CLIPPED_SQL =
  withoutEditPatch(`CASE WHEN octet_length(payload_json)>${CONTINUED_ROW_BYTES}
  AND (
    (json_extract(payload_json,'$.body.kind')='tool-call'
      AND octet_length(json_extract(payload_json,'$.body.input'))>${CONTINUED_TEXT_BYTES})
    OR (json_extract(payload_json,'$.body.kind')='message'
      AND json_type(payload_json,'$.body.blocks')='array'
      AND EXISTS(SELECT 1 FROM json_each(payload_json,'$.body.blocks')
        WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES}))
  )
  THEN 1 ELSE 0 END`)
const PLAN_PROVIDERS_SQL = ACP_TASK_LIST_PLAN_PROVIDERS.map((name) => `'${name}'`).join(',')
export const TASK_LIST_STATUS_FRAME = `(root=1 AND kind='status' AND (
  (json_extract(payload_json,'$.body.providerFrame.provider')='codex'
    AND json_extract(payload_json,'$.body.providerFrame.kind')='notification:turn/plan/updated')
  OR (json_extract(payload_json,'$.body.providerFrame.provider') IN (${PLAN_PROVIDERS_SQL})
    AND json_extract(payload_json,'$.body.providerFrame.kind') IN ('plan','plan_update','plan_removed'))
))`

// SQLite trims only spaces by default. Match String.trim() in dshTodoInput.
const JS_TRIM_CHARS = `char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,
  8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)`

// Prefer open tasks when clipping. Even six-byte JSON escapes fit the 16 KiB excerpt.
const CLIPPED_DSH_SNAPSHOT_SQL = `SELECT CASE WHEN json_valid(input) THEN
      CASE WHEN json_type(input,'$.todos')='array' AND (SELECT count(*) FROM json_each(input))=1
      AND NOT EXISTS (SELECT 1 FROM json_each(input,'$.todos') AS task
        WHERE CASE WHEN task.type='object' THEN
          (SELECT count(*)<>2
            OR count(*) FILTER(WHERE key='content' AND type='text' AND trim(value,${JS_TRIM_CHARS})<>'')<>1
            OR count(*) FILTER(WHERE key='status' AND value IN ('pending','in_progress','completed'))<>1
          FROM json_each(task.value))
        ELSE 1 END) THEN
      (SELECT json_object('todos',json_group_array(json_object('content',label,'status',state)))
        FROM (SELECT label,state FROM (
          SELECT task.key AS position,
            substr(trim(json_extract(task.value,'$.content'),${JS_TRIM_CHARS}),1,121) AS label,
            json_extract(task.value,'$.status') AS state
          FROM json_each(input,'$.todos') AS task
          ORDER BY state='completed',position LIMIT ${DSH_SNAPSHOT_LIMIT}) ORDER BY position)) END
    END AS plan FROM (SELECT json_extract(payload_json,'$.body.input') AS input
      FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? LIMIT 1)`

// Scan newest first. Only project another large plan if its successor may have failed.
export function clipDshSnapshots(db: Database.Database, prefix: readonly [string, string]) {
  let query: ReturnType<Database.Database['prepare']> | undefined
  let kept = false
  const errors = new Set<string | undefined>()
  return ({ itemId, body }: AgentJournalRenderItem, clipped: boolean): boolean => {
    if (!itemId.startsWith('legacy:dsh:')) {
      return false
    }
    if (body.kind === 'message' && body.role === 'tool') {
      const result = body.blocks[0]
      if (result?.type === 'tool-result' && result.isError) {
        errors.add(result.callId)
      }
    }
    if (!clipped || body.kind !== 'tool-call' || !isDshTodoWriteName(body.name)) {
      return false
    }
    if (kept) {
      body.input = null
    } else {
      query ??= db.prepare(CLIPPED_DSH_SNAPSHOT_SQL)
      const plan = query.get(...prefix, itemId)?.plan
      if (typeof plan !== 'string') {
        return false
      }
      body.input = JSON.parse(plan)
      kept = body.state === 'completed' && !errors.has(body.callId)
    }
    body.taskInputShortened = true
    return true
  }
}

function excerptText(text: string, allowance: number): string {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= allowance) {
    return text
  }
  const half = Math.max(64, Math.floor(allowance / 2))
  return `${buf.subarray(0, half).toString('utf8')}\n…\n${buf.subarray(-half).toString('utf8')}`
}

export function fitOversizedItemToBudget(item: AgentJournalRenderItem, maxBytes: number): boolean {
  if (maxBytes <= 0) {
    return false
  }
  if (item.body.kind === 'message') {
    return fitOversizedMessageToBudget(item, maxBytes)
  }
  if (item.body.kind === 'tool-call') {
    return fitOversizedToolCallToBudget(item, maxBytes)
  }
  return fitOversizedGenericItemToBudget(item, maxBytes)
}

function fitOversizedToolCallToBudget(item: AgentJournalRenderItem, maxBytes: number): boolean {
  if (item.body.kind !== 'tool-call') {
    return false
  }
  const serializedInput =
    typeof item.body.input === 'string' ? item.body.input : JSON.stringify(item.body.input ?? '')
  const shellBytes = Buffer.byteLength(
    JSON.stringify({ ...item, body: { ...item.body, input: '', output: undefined } }),
    'utf8'
  )
  let changed = false
  if (item.body.output) {
    const outputBytes = Buffer.byteLength(item.body.output.head, 'utf8')
    const outputLimit = Math.max(256, Math.floor((maxBytes - shellBytes) / 2) - 128)
    if (outputBytes > outputLimit) {
      item.body = {
        ...item.body,
        output: { ...item.body.output, head: excerptText(item.body.output.head, outputLimit) }
      }
      changed = true
    }
  }
  const emptyInputBytes = Buffer.byteLength(
    JSON.stringify({ ...item, body: { ...item.body, input: '' } }),
    'utf8'
  )
  const remaining = Math.max(256, maxBytes - emptyInputBytes - 64)
  if (Buffer.byteLength(serializedInput, 'utf8') > remaining) {
    item.body = { ...item.body, input: excerptText(serializedInput, remaining) }
    changed = true
  }
  return changed
}

function fitOversizedGenericItemToBudget(item: AgentJournalRenderItem, maxBytes: number): boolean {
  const allowance = Math.max(256, maxBytes - 512)
  const { body } = item
  if (body.kind === 'diff' && Buffer.byteLength(body.patch.head, 'utf8') > allowance) {
    item.body = { ...body, patch: { ...body.patch, head: excerptText(body.patch.head, allowance) } }
    return true
  }
  if (
    body.kind === 'status' &&
    body.failure === undefined &&
    Buffer.byteLength(body.text, 'utf8') > allowance
  ) {
    item.body = { ...body, text: excerptText(body.text, allowance) }
    return true
  }
  if (
    body.kind === 'approval' &&
    body.detail !== null &&
    Buffer.byteLength(body.detail, 'utf8') > allowance
  ) {
    item.body = { ...body, detail: excerptText(body.detail, allowance) }
    return true
  }
  if (body.kind === 'question' && Buffer.byteLength(body.question, 'utf8') > allowance) {
    item.body = { ...body, question: excerptText(body.question, allowance) }
    return true
  }
  return false
}

function fitOversizedMessageToBudget(item: AgentJournalRenderItem, maxBytes: number): boolean {
  if (item.body.kind !== 'message' || item.body.blocks.length === 0) {
    return false
  }
  const kept: typeof item.body.blocks = []
  let used = Buffer.byteLength(
    JSON.stringify({ ...item, body: { ...item.body, blocks: [] } }),
    'utf8'
  )
  let changed = false
  for (const block of item.body.blocks) {
    const size = Buffer.byteLength(JSON.stringify(block), 'utf8') + 1
    if (used + size <= maxBytes) {
      kept.push(block)
      used += size
      continue
    }
    changed = true
    if (kept.length === 0 && 'text' in block && typeof block.text === 'string') {
      const allowance = Math.max(256, maxBytes - used - 64)
      kept.push({ ...block, text: excerptText(block.text, allowance) })
    }
    break
  }
  if (changed) {
    item.body = { ...item.body, blocks: kept }
  }
  return changed
}

export function continuedPayload(item: AgentJournalRenderItem, field: 'output' | 'patch') {
  const { body } = item
  return field === 'patch'
    ? body.kind === 'diff'
      ? body.patch
      : undefined
    : body.kind === 'tool-call'
      ? body.output
      : undefined
}

/** A text restored from its row's blob is cut as EXPORT_PAYLOAD cuts an inline one. */
export function cutStoredContinuedField(
  item: AgentJournalRenderItem,
  /** The restored row's UTF-8 JSON, which is what octet_length measures for an inline row. */
  restoredBytes: number | null
): Pick<JournalContinuedPayload, 'field' | 'bytes'> | null {
  if (restoredBytes !== null && restoredBytes <= CONTINUED_ROW_BYTES) {
    return null
  }
  const field = item.body.kind === 'diff' ? 'patch' : 'output'
  const payload = continuedPayload(item, field)
  if (!payload) {
    return null
  }
  const text = Buffer.from(payload.head, 'utf8')
  // A marker from before recorded lengths is measured on the restored item.
  if (
    text.length <= CONTINUED_TEXT_BYTES ||
    (restoredBytes === null &&
      Buffer.byteLength(JSON.stringify(item), 'utf8') <= CONTINUED_ROW_BYTES)
  ) {
    return null
  }
  payload.head = `${text.subarray(0, EXCERPT_BYTES).toString('utf8')}\n…\n${text.subarray(-EXCERPT_BYTES).toString('utf8')}`
  return { field, bytes: text.length }
}

export function takeContinuedField(
  item: AgentJournalRenderItem
): Pick<JournalContinuedPayload, 'field' | 'bytes'> | null {
  const { body } = item
  const payload = body.kind === 'tool-call' ? body.output : body.kind === 'diff' ? body.patch : null
  if (!payload || !('continued' in payload)) {
    return null
  }
  const bytes = Number(payload.continued)
  delete payload.continued
  return { field: body.kind === 'diff' ? 'patch' : 'output', bytes }
}
