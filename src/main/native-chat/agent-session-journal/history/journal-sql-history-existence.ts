import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { isPromptCommand } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { SEND_EFFECTIVE_FENCE_SQL } from '../database/journal-submission-window-indexes'
import type { JournalContinuedPayload } from '../journal-reads'
import { hasJournalTableIndex } from '../database/journal-sql-index-presence'
import { hasJournalStoredOutput } from '../output/journal-stored-output'
import {
  continuedDescriptorBytes,
  fitOversizedItemToBudget
} from '../journal-sql-continuation-payload'
import {
  resolveInlineContinuationItem,
  resolveStoredContinuationItem
} from '../output/journal-stored-output-continuation'
import {
  parsePackedContinuationSubmission,
  type ContinuationSubmissionRow
} from '../continuation/journal-sql-continuation-submissions'

const HISTORY_CHECK_FALLBACK_SCAN_LIMIT = 64
const DELIVERED_PROMPTS = `FROM journal_delivered_prompts INDEXED BY journal_delivered_prompt_position
  WHERE session_id=? AND epoch=? AND sequence>? AND owner_fence<?`

type PromptBounds = readonly [
  sessionId: string,
  epoch: string,
  clear: number,
  beforeFence: number,
  excludeItemId: string
]

function readDeliveredPrompt(
  db: Database.Database,
  bounds: PromptBounds,
  dir: 'ASC' | 'DESC'
): string | null {
  const row = db
    .prepare(`SELECT item_id ${DELIVERED_PROMPTS} AND item_id<>?
    ORDER BY sequence ${dir}, sequence_index ${dir}, ordinal ${dir} LIMIT 1`)
    .get(...bounds)
  return typeof row?.item_id === 'string' ? row.item_id : null
}

export function readLatestDeliveredPrompt(
  db: Database.Database,
  bounds: PromptBounds
): string | null {
  return readDeliveredPrompt(db, bounds, 'DESC')
}

export function readEarliestDeliveredPrompt(
  db: Database.Database,
  bounds: PromptBounds
): string | null {
  return readDeliveredPrompt(db, bounds, 'ASC')
}

/** O(1) indexed check for whether visible delivered conversation history exists after `clear`. */
export function hasJournalConversationHistorySinceClear(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  beforeFence: number
): boolean {
  const accepted = db
    .prepare(`SELECT 1 AS found FROM journal_submission_attempts INDEXED BY journal_submission_acceptance
      WHERE session_id=? AND epoch=? AND dispatch_state='accepted'
        AND accepted_sequence IS NOT NULL AND accepted_sequence>? AND dispatch_fence<?
      LIMIT 1`)
    .get(target.sessionId, target.epoch, clear, beforeFence)
  if (accepted) {
    return true
  }
  const prose = db
    .prepare(`SELECT 1 AS found FROM journal_items INDEXED BY journal_items_status_prose
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
        AND message_role='assistant' AND command_entry=0 AND assistant_prose=1
        AND sequence>? AND owner_fence<?
      LIMIT 1`)
    .get(target.sessionId, target.epoch, clear, beforeFence)
  if (prose) {
    return true
  }
  const prompt = db
    .prepare(`SELECT EXISTS (SELECT 1 ${DELIVERED_PROMPTS}) AS found`)
    .get(target.sessionId, target.epoch, clear, beforeFence)
  if (prompt?.found === 1) {
    return true
  }
  // Retain the existing fallback for recent assistant rows without indexed prose.
  return db
    .prepare(`SELECT message_role FROM journal_items INDEXED BY journal_items_visible_position
      WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>? AND owner_fence<?
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`)
    .all(target.sessionId, target.epoch, clear, beforeFence, HISTORY_CHECK_FALLBACK_SCAN_LIMIT)
    .some((row) => row.message_role === 'assistant')
}

/** Indexed check for whether an ordinary (non-command) submission was already accepted at or after `minFence`. */
export function hasAcceptedOrdinarySubmissionAfter(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  minFence: number,
  beforeFence: number,
  excludeItemId: string
): boolean {
  // Seeks the fence range when built; falls back to the accepted-send index with the exact same predicate.
  const indexName = hasJournalTableIndex(
    db,
    'journal_submission_attempts',
    'journal_submission_accepted_fence'
  )
    ? 'journal_submission_accepted_fence'
    : 'journal_submission_acceptance'
  const rows = db
    .prepare(
      `SELECT item_id, ${SEND_EFFECTIVE_FENCE_SQL} AS effective_fence
        FROM journal_submission_attempts INDEXED BY ${indexName}
        WHERE session_id=? AND epoch=? AND dispatch_state='accepted'
          AND accepted_sequence IS NOT NULL AND item_id<>?
          AND ${SEND_EFFECTIVE_FENCE_SQL}>=? AND ${SEND_EFFECTIVE_FENCE_SQL}<?`
    )
    .iterate(target.sessionId, target.epoch, excludeItemId, minFence, beforeFence)
  let attemptBodyStmt: ReturnType<Database.Database['prepare']> | undefined
  let itemBodyStmt: ReturnType<Database.Database['prepare']> | undefined
  for (const row of rows) {
    const itemId = String(row.item_id)
    attemptBodyStmt ??= db.prepare(
      `SELECT admission_body_json FROM journal_submission_attempts
        WHERE session_id=? AND epoch=? AND item_id=? AND current=1 LIMIT 1`
    )
    const bodyRow = attemptBodyStmt.get(target.sessionId, target.epoch, itemId)
    let rawBody =
      typeof bodyRow?.admission_body_json === 'string' ? bodyRow.admission_body_json : undefined
    if (rawBody === undefined) {
      itemBodyStmt ??= db.prepare(
        `SELECT json_extract(payload_json, '$.body') AS body_json FROM journal_items
          WHERE session_id=? AND epoch=? AND item_id=? LIMIT 1`
      )
      const itemBody = itemBodyStmt.get(target.sessionId, target.epoch, itemId)?.body_json
      rawBody = typeof itemBody === 'string' ? itemBody : undefined
    }
    if (typeof rawBody !== 'string') {
      continue
    }
    try {
      const body: AgentJournalMessageItem = JSON.parse(rawBody)
      if (body.kind === 'message' && !body.command && !isPromptCommand(body)) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

export type ContinuationReplyBudget = {
  remainingBytes: number
  maxIndexDigits: number
  hasItems: boolean
  hasContinued: boolean
  hasSubmissions: boolean
}

function consumeBudget(
  budget: ContinuationReplyBudget | undefined,
  bytes: number,
  hasAny: boolean
): boolean {
  const fits = !budget || !hasAny || budget.remainingBytes >= bytes
  if (budget && fits) {
    budget.remainingBytes -= bytes
  }
  return fits
}

export function hydrateContinuationRows(
  db: Database.Database,
  prefix: readonly [string, string],
  rows: Iterable<SqliteRow>,
  budget: ContinuationReplyBudget | undefined,
  options?: {
    scanBudget?: { remainingRows: number }
    onRow?: (row: SqliteRow) => void
  }
): {
  items: AgentJournalRenderItem[]
  submissions: ContinuationSubmissionRow[]
  continued: JournalContinuedPayload[]
  budgeted: boolean
  truncated: boolean
} {
  const items: AgentJournalRenderItem[] = []
  const submissions: ContinuationSubmissionRow[] = []
  const continued: JournalContinuedPayload[] = []
  let budgeted = false
  let truncated = false
  for (const row of rows) {
    options?.onRow?.(row)
    if (options?.scanBudget) {
      options.scanBudget.remainingRows--
    }
    const json = String(row.payload_json)
    const parsed: AgentJournalRenderItem = JSON.parse(json)
    const stored = hasJournalStoredOutput(parsed)
    const { item, taken } = stored
      ? resolveStoredContinuationItem(db, prefix, json, parsed, row)
      : resolveInlineContinuationItem(db, prefix, parsed, row)
    const clipped = Number(row.clipped) === 1
    let trimmed = false
    let submission: ContinuationSubmissionRow | null = null
    if (budget) {
      let itemBytes =
        stored || item !== parsed
          ? Buffer.byteLength(JSON.stringify(item), 'utf8')
          : Buffer.byteLength(json, 'utf8')
      const itemComma = budget.hasItems ? 1 : 0
      const continuedBytes = taken
        ? continuedDescriptorBytes(item.itemId, item.revision, taken, budget.maxIndexDigits) +
          (budget.hasContinued ? 1 : 0)
        : 0
      if (budget.hasItems && itemBytes + itemComma + continuedBytes > budget.remainingBytes) {
        budgeted = true
        truncated = true
        break
      }
      submission = parsePackedContinuationSubmission(row.submission_packed)
      const subBytes = submission ? submission.bytes + (budget.hasSubmissions ? 1 : 0) : 0
      const overheadBytes = itemComma + continuedBytes + subBytes
      if (!budget.hasItems && itemBytes + overheadBytes > budget.remainingBytes) {
        trimmed = fitOversizedItemToBudget(item, budget.remainingBytes - overheadBytes)
        if (trimmed) {
          itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8')
        }
      }
      if (!consumeBudget(budget, itemBytes + overheadBytes, budget.hasItems)) {
        budgeted = true
        truncated = true
        break
      }
      budget.hasItems = true
      if (taken) {
        budget.hasContinued = true
      }
      if (submission) {
        budget.hasSubmissions = true
      }
    } else {
      submission = parsePackedContinuationSubmission(row.submission_packed)
    }
    if (clipped || trimmed) {
      truncated = true
    }
    if (taken) {
      const { itemId, revision } = item
      continued.push({ index: items.length, itemId, revision, ...taken })
    }
    if (submission) {
      submissions.push(submission)
    }
    items.push(item)
  }
  return { items, submissions, continued, budgeted, truncated }
}
