import { closeSync, openSync, writeSync } from 'node:fs'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  JournalContinuationBoundary,
  JournalContinuationSpill,
  JournalContinuationContext,
  JournalContinuedPayload
} from './journal-reads'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import type { SqliteBindings, SqliteRow } from '../../sqlite/sqlite-statement'
import { hydrateJournalStoredItem, readJournalStoredItem } from './journal-stored-output-rows'
import { hasJournalStoredOutput, journalStoredRowRestoredBytes } from './journal-stored-output'
import {
  readAllContinuationSubmissions,
  readSelectedItemSubmissions
} from './journal-sql-continuation-submissions'

const PAGE = 256
// Rows under this size carry their whole text; a larger tool output or patch streams in byte chunks.
const CONTINUED_ROW_BYTES = 64 * 1024
const CONTINUED_TEXT_BYTES = 32 * 1024
// Byte slices pass NUL; a character cut at either edge only blurs the summary's excerpt.
const EXCERPT_BYTES = 8 * 1024
const SPILL_WRITE_BYTES = 8 * 1024 * 1024

const EXPORT_CONTINUED_BRANCHES = (['output', 'patch'] as const)
  .map(
    (field) => `WHEN octet_length(${field})>${CONTINUED_TEXT_BYTES}
      THEN json_set(p,'$.body.${field}.head',
        CAST(substr(CAST(${field} AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
          CAST(substr(CAST(${field} AS BLOB),-${EXCERPT_BYTES}) AS TEXT),
        '$.body.${field}.continued',octet_length(${field}))`
  )
  .join(' ')

const CLIP_MESSAGE_BLOCKS = `WHEN json_extract(p,'$.body.kind')='message'
    AND json_type(p,'$.body.blocks')='array'
    AND EXISTS(SELECT 1 FROM json_each(p,'$.body.blocks')
      WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES})
  THEN (SELECT json_set(p,'$.body.blocks',coalesce(json_group_array(block),json('[]')))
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
const exportPayloadSql = (clipMessageBlocks: boolean): string =>
  `CASE WHEN octet_length(payload_json)<=${CONTINUED_ROW_BYTES} THEN payload_json
  ELSE (SELECT CASE ${EXPORT_CONTINUED_BRANCHES}${clipMessageBlocks ? ` ${CLIP_MESSAGE_BLOCKS}` : ''} ELSE p END
    FROM (SELECT payload_json AS p,
      json_extract(payload_json,'$.body.output.head') AS output,
      json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1)) END`

const EXPORT_PAYLOAD = exportPayloadSql(false)
const EXPORT_BOUNDED_PAYLOAD = exportPayloadSql(true)
const MESSAGE_CLIPPED_SQL = `CASE WHEN octet_length(payload_json)>${CONTINUED_ROW_BYTES}
  AND json_extract(payload_json,'$.body.kind')='message'
  AND json_type(payload_json,'$.body.blocks')='array'
  AND EXISTS(SELECT 1 FROM json_each(payload_json,'$.body.blocks')
    WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>${CONTINUED_TEXT_BYTES})
  THEN 1 ELSE 0 END`

/** The logical cursor of the ready head that owns this epoch; an unready or retired head has none. */
export function journalDomainContextHead(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): AgentJournalCursor {
  const head = db
    .prepare(`SELECT epoch, last_sequence, context_boundary FROM journal_chat_state
    WHERE session_id=?`)
    .get(target.sessionId)
  if (head?.epoch === null || head?.epoch === undefined || String(head.epoch) !== target.epoch) {
    throw new Error('journal item read targets a chat epoch that is not current')
  }
  return {
    epoch: journalContextEpoch(target.epoch, Number(head.context_boundary)),
    sequence: Number(head.last_sequence)
  }
}

type JournalContinuationItemsPage = {
  items: AgentJournalRenderItem[]
  continued: JournalContinuedPayload[]
  truncated: boolean
  next: SqliteBindings | null
}

export type JournalContinuationRead =
  | { kind: 'continuation-context'; boundary?: JournalContinuationBoundary }
  | { kind: 'continuation-spill'; spill: JournalContinuationSpill }

export type JournalContinuationReadResult =
  | { kind: 'continuation-context'; context: JournalContinuationContext }
  | { kind: 'continuation-spill'; bytes: number | null }

export function readJournalDomainContinuation(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  operation: JournalContinuationRead
): JournalContinuationReadResult {
  return operation.kind === 'continuation-context'
    ? {
        kind: 'continuation-context',
        context: readJournalDomainContinuationContext(db, target, operation.boundary)
      }
    : spillJournalDomainContinuation(db, target, operation.spill)
}

/**
 * An explicit export, one reader snapshot answered in one reply, so the reply limit bounds the
 * transcript items; a large tool output or patch counts only as its excerpt.
 */
function readJournalDomainContinuationContext(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  boundary?: JournalContinuationBoundary
): JournalContinuationContext {
  const items: AgentJournalRenderItem[] = []
  const continued: JournalContinuedPayload[] = []
  // One snapshot: the head and clear boundary hold for every page.
  const cursor = journalDomainContextHead(db, target)
  const clear = Number(
    db
      .prepare(`SELECT MAX(sequence) AS sequence FROM journal_items INDEXED BY journal_items_context_clear
      WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1`)
      .get(target.sessionId, target.epoch)?.sequence ?? 0
  )
  const budget =
    boundary?.maxReplyBytes !== undefined ? { remainingBytes: boundary.maxReplyBytes } : undefined
  let truncated = false
  for (let after: SqliteBindings = []; ;) {
    const page = readJournalDomainContinuationItemsPage(
      db,
      target,
      clear,
      boundary,
      after,
      budget,
      items.length
    )
    truncated ||= page.truncated
    for (const part of page.continued) {
      continued.push({ ...part, index: part.index + items.length })
    }
    items.push(...page.items)
    if (!page.next) {
      break
    }
    after = page.next
  }
  if (budget) {
    items.reverse()
    continued.reverse()
    for (const part of continued) {
      part.index = items.length - 1 - part.index
    }
  }
  const submissions = boundary
    ? readSelectedItemSubmissions(db, target, clear, boundary, items)
    : readAllContinuationSubmissions(db, target, clear)
  return { cursor, items, submissions, continued, truncated }
}

function consumeReplyBudget(
  budget: { remainingBytes: number } | undefined,
  bytes: number,
  hasAny: boolean
): boolean {
  const fits = !budget || !hasAny || budget.remainingBytes >= bytes
  if (budget && fits) {
    budget.remainingBytes -= bytes
  }
  return fits
}

function readJournalDomainContinuationItemsPage(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary | undefined,
  after: SqliteBindings,
  budget?: { remainingBytes: number },
  prior = 0
): JournalContinuationItemsPage {
  const prefix = [target.sessionId, target.epoch] as const
  const continued: JournalContinuedPayload[] = []
  const [cmp, dir] = budget ? ['<', 'DESC'] : ['>', 'ASC']
  const boundaryParams = boundary
    ? [boundary.beforeFence, agentJournalSubmissionKey(boundary.excludeSubmission)]
    : []
  const rows = db
    .prepare(`SELECT ${budget ? EXPORT_BOUNDED_PAYLOAD : EXPORT_PAYLOAD} AS payload_json,
      ${budget ? MESSAGE_CLIPPED_SQL : '0'} AS clipped,
      output_blob, item_owner_json, sequence, sequence_index, ordinal
    FROM journal_items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>?
      ${boundary ? 'AND owner_fence<? AND item_id<>?' : ''}
      ${after.length ? `AND (sequence, sequence_index, ordinal)${cmp}(?, ?, ?)` : ''}
    ORDER BY sequence ${dir}, sequence_index ${dir}, ordinal ${dir} LIMIT ?`)
    .iterate(...prefix, clear, ...boundaryParams, ...after, PAGE)
  const items: AgentJournalRenderItem[] = []
  let last: SqliteRow | undefined
  let count = 0
  let budgeted = false
  let truncated = false
  for (const row of rows) {
    last = { sequence: row.sequence, sequence_index: row.sequence_index, ordinal: row.ordinal }
    count++
    const json = String(row.payload_json)
    const parsed: AgentJournalRenderItem = JSON.parse(json)
    const stored = hasJournalStoredOutput(parsed)
    const restoredBytes = stored ? journalStoredRowRestoredBytes(json, parsed) : null
    const item = hydrateJournalStoredItem(db, prefix, parsed, row.output_blob, row.item_owner_json)
    const taken = stored ? cutStoredContinuedField(item, restoredBytes) : takeContinuedField(item)
    let itemBytes = Buffer.byteLength(stored ? JSON.stringify(item) : json, 'utf8')
    const clipped = Number(row.clipped) === 1
    let trimmed = false
    if (budget && prior + items.length === 0 && itemBytes > budget.remainingBytes) {
      trimmed = fitOversizedMessageToBudget(item, budget.remainingBytes)
      if (trimmed) {
        itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8')
      }
    }
    if (!consumeReplyBudget(budget, itemBytes, prior + items.length > 0)) {
      budgeted = true
      truncated = true
      break
    }
    if (clipped || trimmed) {
      truncated = true
    }
    if (taken) {
      const { itemId, revision } = item
      continued.push({ index: items.length, itemId, revision, ...taken })
    }
    items.push(item)
  }
  const tail = !budgeted && count === PAGE ? last : undefined
  const next: SqliteBindings = tail ? [tail.sequence, tail.sequence_index, tail.ordinal] : []
  return { items, continued, truncated, next: next.length ? next : null }
}

function fitOversizedMessageToBudget(item: AgentJournalRenderItem, maxBytes: number): boolean {
  if (item.body.kind !== 'message' || item.body.blocks.length === 0 || maxBytes <= 0) {
    return false
  }
  const kept: typeof item.body.blocks = []
  let used = Buffer.byteLength(JSON.stringify({ ...item, body: { ...item.body, blocks: [] } }), 'utf8')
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
      const buf = Buffer.from(block.text, 'utf8')
      const half = Math.max(64, Math.floor(allowance / 2))
      const excerpt =
        buf.length > allowance
          ? `${buf.subarray(0, half).toString('utf8')}\n…\n${buf.subarray(-half).toString('utf8')}`
          : block.text
      kept.push({ ...block, text: excerpt })
    }
    break
  }
  if (changed) {
    item.body = { ...item.body, blocks: kept }
  }
  return changed
}

function continuedPayload(item: AgentJournalRenderItem, field: 'output' | 'patch') {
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
function cutStoredContinuedField(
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

function takeContinuedField(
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

/**
 * Writes one continued text's stored UTF-8 bytes to a new private file, extracting it once; the
 * reply carries only the size, so the text never crosses to main. Null once it is gone or revised.
 */
function spillJournalDomainContinuation(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  spill: JournalContinuationSpill
): { kind: 'continuation-spill'; bytes: number | null } {
  // A blob passes NUL, which text functions stop at.
  const row = db
    .prepare(`SELECT CASE WHEN octet_length(output_blob) IS NULL
        THEN CAST(json_extract(payload_json,?) AS BLOB) END AS bytes,
      CASE WHEN octet_length(output_blob) IS NOT NULL THEN payload_json END AS stored_json, output_blob
      FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND revision=?`)
    .get(`$.body.${spill.field}.head`, target.sessionId, target.epoch, spill.itemId, spill.revision)
  const bytes =
    row?.output_blob instanceof Uint8Array ? storedSpillBytes(db, target, spill, row) : row?.bytes
  if (!(bytes instanceof Uint8Array)) {
    return { kind: 'continuation-spill', bytes: null }
  }
  const fd = openSync(spill.path, 'wx', 0o600)
  try {
    for (let offset = 0; offset < bytes.length;) {
      offset += writeSync(fd, bytes, offset, Math.min(SPILL_WRITE_BYTES, bytes.length - offset))
    }
  } finally {
    closeSync(fd)
  }
  return { kind: 'continuation-spill', bytes: bytes.length }
}

/** A stored text's UTF-8 bytes, restored from its blob; none when the blob can't be read. */
function storedSpillBytes(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  spill: JournalContinuationSpill,
  row: SqliteRow
): Buffer | null {
  const item = readJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    row.stored_json,
    row.output_blob
  )
  const payload = hasJournalStoredOutput(item) ? undefined : continuedPayload(item, spill.field)
  return payload ? Buffer.from(payload.head, 'utf8') : null
}
