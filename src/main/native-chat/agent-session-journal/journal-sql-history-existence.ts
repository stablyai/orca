import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isPromptCommand } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { JournalContinuedPayload } from './journal-reads'
import { hasJournalStoredOutput } from './journal-stored-output'
import {
  EXPORT_BOUNDED_PAYLOAD,
  ITEM_CLIPPED_SQL,
  fitOversizedItemToBudget
} from './journal-sql-continuation-payload'
import {
  EXPORT_STORED_BLOB,
  resolveInlineContinuationItem,
  resolveStoredContinuationItem
} from './journal-stored-output-continuation'

const HISTORY_CHECK_FALLBACK_SCAN_LIMIT = 64
const INDEXED_FALLBACK_PER_ROLE_LIMIT = 16
const CONSUMED_CHECK_LIMIT = 16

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
  // Bounded fallback for imported transcripts without submission attempts or prose rows.
  const recent = db
    .prepare(`SELECT item_id, kind, message_role FROM journal_items INDEXED BY journal_items_visible_position
      WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>? AND owner_fence<?
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`)
    .all(target.sessionId, target.epoch, clear, beforeFence, HISTORY_CHECK_FALLBACK_SCAN_LIMIT)
  for (const row of recent) {
    if (row.kind !== 'message') {
      continue
    }
    if (row.message_role === 'assistant') {
      return true
    }
    if (row.message_role === 'user') {
      const attempt = db
        .prepare(`SELECT dispatch_state, queued FROM journal_submission_attempts INDEXED BY journal_submission_item
          WHERE session_id=? AND epoch=? AND item_id=? AND current=1 LIMIT 1`)
        .get(target.sessionId, target.epoch, String(row.item_id))
      if (!attempt || (attempt.dispatch_state === 'accepted' && Number(attempt.queued) === 0)) {
        return true
      }
    }
  }
  return false
}

/** O(1) indexed check for whether an ordinary (non-command) submission was already accepted after `minSequence`. */
export function hasAcceptedOrdinarySubmissionAfter(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  minSequence: number,
  beforeFence: number,
  excludeItemId: string
): boolean {
  const rows = db
    .prepare(`SELECT item_id, admission_body_json FROM journal_submission_attempts INDEXED BY journal_submission_acceptance
      WHERE session_id=? AND epoch=? AND dispatch_state='accepted'
        AND accepted_sequence IS NOT NULL AND accepted_sequence>? AND dispatch_fence<? AND item_id<>?
      ORDER BY accepted_sequence DESC LIMIT ?`)
    .all(
      target.sessionId,
      target.epoch,
      minSequence,
      beforeFence,
      excludeItemId,
      CONSUMED_CHECK_LIMIT
    )
  for (const row of rows) {
    const rawBody =
      typeof row.admission_body_json === 'string'
        ? row.admission_body_json
        : db
            .prepare(`SELECT json_extract(payload_json, '$.body') AS body_json FROM journal_items
              WHERE session_id=? AND epoch=? AND item_id=? LIMIT 1`)
            .get(target.sessionId, target.epoch, String(row.item_id))?.body_json
    if (typeof rawBody !== 'string') {
      continue
    }
    try {
      const body = JSON.parse(rawBody) as Partial<AgentJournalMessageItem>
      if (
        body.kind === 'message' &&
        !body.command &&
        !isPromptCommand(body as AgentJournalMessageItem)
      ) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

/** O(log N) indexed fallback when >256 status/reasoning rows fill the tail: pulls newest user prompts + assistant prose. */
export function readIndexedConversationFallbackRows(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  beforeFence: number,
  excludeItemId: string
): SqliteRow[] {
  const cols = `${EXPORT_BOUNDED_PAYLOAD} AS payload_json, ${ITEM_CLIPPED_SQL} AS clipped,
    ${EXPORT_STORED_BLOB} AS output_blob, item_owner_json, kind, message_role, sequence, sequence_index, ordinal`
  const prompts = db
    .prepare(`SELECT ${cols} FROM journal_items INDEXED BY journal_items_status_prompt
      WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1 AND sequence>? AND owner_fence<? AND item_id<>?
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`)
    .all(
      target.sessionId,
      target.epoch,
      clear,
      beforeFence,
      excludeItemId,
      INDEXED_FALLBACK_PER_ROLE_LIMIT
    )
  const prose = db
    .prepare(`SELECT ${cols} FROM journal_items INDEXED BY journal_items_status_prose
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
        AND message_role='assistant' AND command_entry=0 AND assistant_prose=1
        AND sequence>? AND owner_fence<? AND item_id<>?
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`)
    .all(
      target.sessionId,
      target.epoch,
      clear,
      beforeFence,
      excludeItemId,
      INDEXED_FALLBACK_PER_ROLE_LIMIT
    )
  return [...prompts, ...prose].sort(
    (a, b) =>
      Number(b.sequence) - Number(a.sequence) ||
      Number(b.sequence_index) - Number(a.sequence_index) ||
      Number(b.ordinal) - Number(a.ordinal)
  )
}

function consumeBudget(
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

export function hydrateContinuationRows(
  db: Database.Database,
  prefix: readonly [string, string],
  rows: Iterable<SqliteRow>,
  budget: { remainingBytes: number } | undefined,
  prior: number,
  options?: {
    excludeStatus?: boolean
    scanBudget?: { remainingRows: number }
    onRow?: (row: SqliteRow) => void
  }
): {
  items: AgentJournalRenderItem[]
  continued: JournalContinuedPayload[]
  budgeted: boolean
  truncated: boolean
} {
  const items: AgentJournalRenderItem[] = []
  const continued: JournalContinuedPayload[] = []
  let budgeted = false
  let truncated = false
  for (const row of rows) {
    options?.onRow?.(row)
    if (options?.scanBudget) {
      options.scanBudget.remainingRows--
    }
    if (options?.excludeStatus && (row.kind === 'status' || row.message_role === 'reasoning')) {
      continue
    }
    const json = String(row.payload_json)
    const parsed: AgentJournalRenderItem = JSON.parse(json)
    const stored = hasJournalStoredOutput(parsed)
    const { item, taken } = stored
      ? resolveStoredContinuationItem(db, prefix, json, parsed, row)
      : resolveInlineContinuationItem(db, prefix, parsed, row)
    const clipped = Number(row.clipped) === 1
    let trimmed = false
    if (budget) {
      let itemBytes = Buffer.byteLength(stored ? JSON.stringify(item) : json, 'utf8')
      if (prior + items.length === 0 && itemBytes > budget.remainingBytes) {
        trimmed = fitOversizedItemToBudget(item, budget.remainingBytes)
        if (trimmed) {
          itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8')
        }
      }
      if (!consumeBudget(budget, itemBytes, prior + items.length > 0)) {
        budgeted = true
        truncated = true
        break
      }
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
  return { items, continued, budgeted, truncated }
}
