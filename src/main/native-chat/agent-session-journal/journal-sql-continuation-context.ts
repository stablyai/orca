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

const PAGE = 256
// Rows under this size carry their whole text; a larger tool output or patch streams in byte chunks.
const CONTINUED_ROW_BYTES = 64 * 1024
const CONTINUED_TEXT_BYTES = 32 * 1024
// Byte slices pass NUL; a character cut at either edge only blurs the summary's excerpt.
const EXCERPT_BYTES = 8 * 1024
const SPILL_WRITE_BYTES = 8 * 1024 * 1024

/**
 * Built in SQLite, so neither the reader nor main holds a large text: a continued field keeps only
 * its start and end as an excerpt for the short hand-off summary, and is marked continued. The
 * subquery isn't flattened, so each text is extracted once.
 */
const EXPORT_PAYLOAD = `CASE WHEN octet_length(payload_json)<=${CONTINUED_ROW_BYTES} THEN payload_json
  ELSE (SELECT CASE ${(['output', 'patch'] as const)
    .map(
      (field) => `WHEN octet_length(${field})>${CONTINUED_TEXT_BYTES}
      THEN json_set(p,'$.body.${field}.head',
        CAST(substr(CAST(${field} AS BLOB),1,${EXCERPT_BYTES}) AS TEXT)||char(10)||'…'||char(10)||
          CAST(substr(CAST(${field} AS BLOB),-${EXCERPT_BYTES}) AS TEXT),
        '$.body.${field}.continued',octet_length(${field}))`
    )
    .join(' ')} ELSE p END
    FROM (SELECT payload_json AS p,
      json_extract(payload_json,'$.body.output.head') AS output,
      json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1)) END`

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

/** Where the next export page starts: the chat's sends, then items in visible order. */
type JournalContinuationFrom = { part: 'items' | 'sends'; after: SqliteBindings }

type JournalContinuationPage = Omit<JournalContinuationContext, 'cursor'> & {
  next: JournalContinuationFrom | null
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
 * whole context; a large tool output or patch counts only as its excerpt.
 */
function readJournalDomainContinuationContext(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  boundary?: JournalContinuationBoundary
): JournalContinuationContext {
  const items: AgentJournalRenderItem[] = []
  const submissions: JournalContinuationContext['submissions'][number][] = []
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
  const read = (from?: JournalContinuationFrom) => {
    const prior = from?.part === 'items' ? items.length : submissions.length
    return readJournalDomainContinuationPage(db, target, clear, boundary, from, budget, prior)
  }
  for (let page = read(); ; page = read(page.next)) {
    for (const part of page.continued) {
      continued.push({ ...part, index: part.index + items.length })
    }
    items.push(...page.items)
    submissions.push(...page.submissions)
    if (!page.next) {
      if (budget) {
        items.reverse()
        submissions.reverse()
        continued.reverse()
        for (const part of continued) {
          part.index = items.length - 1 - part.index
        }
      }
      return { cursor, items, submissions, continued }
    }
  }
}

function consumeReplyBudget(
  budget: { remainingBytes: number } | undefined,
  bytes: number,
  hasAny: boolean
): boolean {
  if (!budget) {
    return true
  }
  if (hasAny && budget.remainingBytes < bytes) {
    return false
  }
  budget.remainingBytes -= bytes
  return true
}

/** One query page of an export: the chat's sends first so retained items keep their delivery state. */
function readJournalDomainContinuationPage(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary | undefined,
  from: JournalContinuationFrom = { part: 'sends', after: [] },
  budget?: { remainingBytes: number },
  prior = 0
): JournalContinuationPage {
  const prefix = [target.sessionId, target.epoch] as const
  const continued: JournalContinuedPayload[] = []
  const page = { items: [], submissions: [], continued, next: null }
  const { after } = from
  const [cmp, dir] = budget ? ['<', 'DESC'] : ['>', 'ASC']
  if (from.part === 'sends') {
    const rows = db
      .prepare(`SELECT payload_json, submitted_at, ordinal, message_id
      FROM journal_submission_attempts INDEXED BY journal_submission_order
      WHERE session_id=? AND epoch=? AND current=1
        ${clear > 0 ? 'AND accepted_sequence>?' : ''}
        ${boundary ? 'AND dispatch_fence<? AND message_id<>?' : ''}
        ${after.length ? `AND (submitted_at, ordinal, message_id)${cmp}(?, ?, ?)` : ''}
      ORDER BY submitted_at ${dir}, ordinal ${dir}, message_id ${dir} LIMIT ?`)
      .all(
        ...prefix,
        ...(clear > 0 ? [clear] : []),
        ...(boundary ? [boundary.beforeFence, boundary.excludeSubmission] : []),
        ...after,
        PAGE
      )
    const submissions: JournalContinuationContext['submissions'][number][] = []
    let budgeted = false
    for (const row of rows) {
      const json = String(row.payload_json)
      if (!consumeReplyBudget(budget, Buffer.byteLength(json, 'utf8'), prior + submissions.length > 0)) {
        budgeted = true
        break
      }
      submissions.push(JSON.parse(json))
    }
    const next = budgeted ? [] : nextPage(rows, ['submitted_at', 'ordinal', 'message_id'])
    return { ...page, submissions, next: { part: next.length ? 'sends' : 'items', after: next } }
  }
  const boundaryParams = boundary
    ? [boundary.beforeFence, agentJournalSubmissionKey(boundary.excludeSubmission)]
    : []
  const rows = db
    .prepare(`SELECT ${EXPORT_PAYLOAD} AS payload_json, output_blob, item_owner_json, sequence, sequence_index, ordinal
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
  for (const row of rows) {
    last = { sequence: row.sequence, sequence_index: row.sequence_index, ordinal: row.ordinal }
    count++
    const json = String(row.payload_json)
    const parsed: AgentJournalRenderItem = JSON.parse(json)
    const stored = hasJournalStoredOutput(parsed)
    const restoredBytes = stored ? journalStoredRowRestoredBytes(json, parsed) : null
    const item = hydrateJournalStoredItem(
      db,
      prefix,
      parsed,
      row.output_blob,
      row.item_owner_json
    )
    const taken = stored ? cutStoredContinuedField(item, restoredBytes) : takeContinuedField(item)
    const itemBytes = Buffer.byteLength(stored ? JSON.stringify(item) : json, 'utf8')
    if (!consumeReplyBudget(budget, itemBytes, prior + items.length > 0)) {
      budgeted = true
      break
    }
    if (taken) {
      const { itemId, revision } = item
      continued.push({ index: items.length, itemId, revision, ...taken })
    }
    items.push(item)
  }
  const tail = !budgeted && count === PAGE ? last : undefined
  const next: SqliteBindings = tail ? [tail.sequence, tail.sequence_index, tail.ordinal] : []
  return { ...page, items, next: next.length ? { part: 'items', after: next } : null }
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

/** The keyset after a full page; empty once a short page proves nothing follows. */
function nextPage(rows: readonly SqliteRow[], columns: readonly string[]): SqliteBindings {
  const last = rows.at(-1)
  return last && rows.length === PAGE ? columns.map((column) => last[column]) : []
}
