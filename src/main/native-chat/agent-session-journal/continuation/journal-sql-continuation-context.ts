import { closeSync, openSync, writeSync } from 'node:fs'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  JournalContinuationBoundary,
  JournalContinuationExcerpt,
  JournalContinuationSpill,
  JournalContinuationContext,
  JournalContinuedPayload
} from '../journal-reads'
import { journalContextEpoch } from '../context-epochs/journal-context-epoch'
import type { SqliteBindings, SqliteRow } from '../../../sqlite/sqlite-statement'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import { hasJournalStoredOutput, journalItemOutputPreview } from '../output/journal-stored-output'
import {
  hasAcceptedOrdinarySubmissionAfter,
  hasJournalConversationHistorySinceClear,
  hydrateContinuationRows,
  type ContinuationReplyBudget
} from '../history/journal-sql-history-existence'
import {
  continuationSubmissionColumnSql,
  continuationSubmissionParams,
  readAllContinuationSubmissions,
  sortContinuationSubmissions,
  type ContinuationSubmissionRow
} from './journal-sql-continuation-submissions'
import {
  continuationReplyEnvelopeBytes,
  EXPORT_BOUNDED_PAYLOAD,
  EXPORT_PAYLOAD,
  ITEM_CLIPPED_SQL,
  continuedPayload,
  maxContinuedIndexDigits
} from '../journal-sql-continuation-payload'
import { readHandoffContinuation } from '../journal-sql-continuation-fallback'
import { journalPromptEligibilityReady } from '../database/journal-prompt-eligibility'
import { EXPORT_STORED_BLOB } from '../output/journal-stored-output-continuation'
import { readStoredOutputExcerpts } from '../output/journal-stored-output-excerpt'

const PAGE = 256
const SPILL_WRITE_BYTES = 8 * 1024 * 1024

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

function latestClear(db: Database.Database, target: { sessionId: string; epoch: string }) {
  return db
    .prepare(`SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
      WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 ORDER BY sequence DESC LIMIT 1`)
    .get(target.sessionId, target.epoch)
}

export function journalDomainContextFloor(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): AgentJournalCursor | null {
  const row = latestClear(db, target)
  return row
    ? { epoch: journalDomainContextHead(db, target).epoch, sequence: Number(row.sequence) }
    : null
}

type JournalContinuationItemsPage = {
  items: AgentJournalRenderItem[]
  submissions: ContinuationSubmissionRow[]
  continued: JournalContinuedPayload[]
  truncated: boolean
  next: SqliteBindings | null
}

export type JournalContinuationRead =
  | { kind: 'continuation-context'; boundary?: JournalContinuationBoundary }
  | { kind: 'continuation-excerpts'; epoch: string; parts: readonly JournalContinuationExcerpt[] }
  | { kind: 'continuation-spill'; spill: JournalContinuationSpill }

export type JournalContinuationReadResult =
  | { kind: 'continuation-context'; context: JournalContinuationContext }
  | { kind: 'continuation-excerpts'; excerpts: readonly (string | null)[] }
  | { kind: 'continuation-spill'; bytes: number | null }

export function readJournalDomainContinuation(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  operation: JournalContinuationRead
): JournalContinuationReadResult {
  switch (operation.kind) {
    case 'continuation-context':
      return {
        kind: operation.kind,
        context: readJournalDomainContinuationContext(db, target, operation.boundary)
      }
    case 'continuation-excerpts':
      return {
        kind: operation.kind,
        excerpts:
          journalDomainContextHead(db, target).epoch === operation.epoch
            ? readStoredOutputExcerpts(db, [target.sessionId, target.epoch], operation.parts)
            : []
      }
    case 'continuation-spill':
      return spillJournalDomainContinuation(db, target, operation.spill)
  }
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
  const clear = Number(latestClear(db, target)?.sequence ?? 0)
  if (
    (boundary?.checkHistoryOnly || boundary?.excludeStatus) &&
    !journalPromptEligibilityReady(db, target.sessionId)
  ) {
    return {
      cursor,
      items: [],
      submissions: [],
      continued: [],
      truncated: false,
      promptEligibilityPending: true
    }
  }
  if (boundary?.checkHistoryOnly) {
    return {
      cursor,
      items: [],
      submissions: [],
      continued: [],
      truncated: false,
      hasConversationHistory: hasJournalConversationHistorySinceClear(
        db,
        target,
        clear,
        boundary.beforeFence
      )
    }
  }
  if (boundary?.checkConsumedAtOrAfterFence !== undefined) {
    return {
      cursor,
      items: [],
      submissions: [],
      continued: [],
      truncated: false,
      handoffAlreadyConsumed: hasAcceptedOrdinarySubmissionAfter(
        db,
        target,
        boundary.checkConsumedAtOrAfterFence,
        boundary.beforeFence,
        agentJournalSubmissionKey(boundary.excludeSubmission)
      )
    }
  }
  const envelopeBytes =
    boundary?.maxReplyBytes !== undefined ? continuationReplyEnvelopeBytes(cursor) : 0
  if (boundary?.excludeStatus) {
    return {
      cursor,
      ...readHandoffContinuation(db, target, clear, boundary, envelopeBytes)
    }
  }
  const budget: ContinuationReplyBudget | undefined =
    boundary?.maxReplyBytes !== undefined
      ? {
          remainingBytes: Math.max(0, boundary.maxReplyBytes - envelopeBytes),
          maxIndexDigits: maxContinuedIndexDigits(boundary.maxReplyBytes),
          hasItems: false,
          hasContinued: false,
          hasSubmissions: false
        }
      : undefined
  const scanBudget =
    boundary?.maxScanRows !== undefined ? { remainingRows: boundary.maxScanRows } : undefined
  const submissionRows: ContinuationSubmissionRow[] = []
  let truncated = false
  for (let after: SqliteBindings = []; ;) {
    const page = readJournalDomainContinuationItemsPage(
      db,
      target,
      clear,
      boundary,
      after,
      budget,
      scanBudget
    )
    truncated ||= page.truncated
    for (const part of page.continued) {
      continued.push({ ...part, index: part.index + items.length })
    }
    items.push(...page.items)
    submissionRows.push(...page.submissions)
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
    ? sortContinuationSubmissions(submissionRows)
    : readAllContinuationSubmissions(db, target, clear)
  return { cursor, items, submissions, continued, truncated }
}

function readJournalDomainContinuationItemsPage(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary | undefined,
  after: SqliteBindings,
  budget?: ContinuationReplyBudget,
  scanBudget?: { remainingRows: number }
): JournalContinuationItemsPage {
  const prefix = [target.sessionId, target.epoch] as const
  const [cmp, dir] = budget ? ['<', 'DESC'] : ['>', 'ASC']
  const subParams = boundary ? continuationSubmissionParams(clear, boundary) : []
  const boundaryParams = boundary
    ? [boundary.beforeFence, agentJournalSubmissionKey(boundary.excludeSubmission)]
    : []
  const pageLimit = scanBudget ? Math.min(PAGE, Math.max(0, scanBudget.remainingRows)) : PAGE
  if (pageLimit === 0) {
    return { items: [], submissions: [], continued: [], truncated: true, next: null }
  }
  const rows = db
    .prepare(`SELECT ${budget ? EXPORT_BOUNDED_PAYLOAD : EXPORT_PAYLOAD} AS payload_json,
      ${budget ? ITEM_CLIPPED_SQL : '0'} AS clipped,
      ${EXPORT_STORED_BLOB} AS output_blob, item_owner_json,
      ${boundary ? `${continuationSubmissionColumnSql(clear)} AS submission_packed,` : ''}
      kind, message_role, sequence, sequence_index, ordinal
    FROM journal_items AS items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>?
      ${boundary ? 'AND owner_fence<? AND item_id<>?' : ''}
      ${after.length ? `AND (sequence, sequence_index, ordinal)${cmp}(?, ?, ?)` : ''}
    ORDER BY sequence ${dir}, sequence_index ${dir}, ordinal ${dir} LIMIT ?`)
    .iterate(...subParams, ...prefix, clear, ...boundaryParams, ...after, pageLimit)
  let last: SqliteRow | undefined
  let count = 0
  const result = hydrateContinuationRows(db, prefix, rows, budget, {
    scanBudget,
    onRow: (row) => {
      last = { sequence: row.sequence, sequence_index: row.sequence_index, ordinal: row.ordinal }
      count++
    }
  })
  let { budgeted, truncated } = result
  if (scanBudget && scanBudget.remainingRows <= 0 && count === pageLimit) {
    budgeted = true
    truncated = true
  }
  const tail = !budgeted && count === pageLimit ? last : undefined
  const next: SqliteBindings = tail ? [tail.sequence, tail.sequence_index, tail.ordinal] : []
  return {
    items: result.items,
    submissions: result.submissions,
    continued: result.continued,
    truncated,
    next: next.length ? next : null
  }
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

/** A stored text's UTF-8 bytes, restored from its blob; falls back to its inline preview if corrupt. */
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
  const payload = continuedPayload(
    hasJournalStoredOutput(item) ? journalItemOutputPreview(item) : item,
    spill.field
  )
  return payload ? Buffer.from(payload.head, 'utf8') : null
}
