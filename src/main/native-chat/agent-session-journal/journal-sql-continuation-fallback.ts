import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalContinuationBoundary, JournalContinuedPayload } from './journal-reads'
import { hasJournalStoredOutput } from './journal-stored-output'
import {
  EXPORT_BOUNDED_PAYLOAD,
  EXPORT_PAYLOAD,
  ITEM_CLIPPED_SQL,
  fitOversizedItemToBudget
} from './journal-sql-continuation-payload'
import {
  EXPORT_STORED_BLOB,
  resolveInlineContinuationItem,
  resolveStoredContinuationItem
} from './journal-stored-output-continuation'

const INDEXED_FALLBACK_PER_ROLE_LIMIT = 16

export type HydratedContinuationEntry = {
  item: AgentJournalRenderItem
  bytes: number
  continued: Pick<JournalContinuedPayload, 'field' | 'bytes'> | null
  sequence: number
  sequenceIndex: number
  ordinal: number
}

function isConversationMessage(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'message' && (item.body.role === 'user' || item.body.role === 'assistant')
  )
}

/** O(log N) indexed fallback when non-conversation rows fill a truncated tail: pulls newest user prompts + assistant prose. */
export function readIndexedConversationFallbackRows(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  beforeFence: number,
  excludeItemId: string,
  options?: { bounded?: boolean }
): SqliteRow[] {
  const bounded = options?.bounded ?? true
  const cols = `${bounded ? EXPORT_BOUNDED_PAYLOAD : EXPORT_PAYLOAD} AS payload_json,
    ${bounded ? ITEM_CLIPPED_SQL : '0'} AS clipped,
    ${EXPORT_STORED_BLOB} AS output_blob, item_id, item_owner_json, kind, message_role, sequence, sequence_index, ordinal`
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
    onItem?: (entry: HydratedContinuationEntry) => void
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
    let itemBytes = 0
    if (budget) {
      itemBytes = Buffer.byteLength(stored ? JSON.stringify(item) : json, 'utf8')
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
    options?.onItem?.({
      item,
      bytes: itemBytes,
      continued: taken,
      sequence: Number(row.sequence),
      sequenceIndex: Number(row.sequence_index),
      ordinal: Number(row.ordinal)
    })
    items.push(item)
  }
  return { items, continued, budgeted, truncated }
}

/**
 * When a truncated tail contains tool/non-conversation rows (or misses prompts/prose), pull newest
 * prompts + assistant prose via O(log N) indexes and prioritize them within maxReplyBytes.
 */
export function mergeIndexedConversationFallback(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary,
  tailEntries: readonly HydratedContinuationEntry[],
  bounded: boolean
): { items: AgentJournalRenderItem[]; continued: JournalContinuedPayload[] } | null {
  const hasTailUserPrompt = tailEntries.some(
    ({ item }) => item.body.kind === 'message' && item.body.role === 'user'
  )
  const hasTailAssistantProse = tailEntries.some(
    ({ item }) => item.body.kind === 'message' && item.body.role === 'assistant'
  )
  const hasNonConversationTail = tailEntries.some(({ item }) => !isConversationMessage(item))
  if (hasTailUserPrompt && hasTailAssistantProse && !hasNonConversationTail) {
    return null
  }
  const seenIds = new Set(tailEntries.map((entry) => entry.item.itemId))
  const missingFallbackRows = readIndexedConversationFallbackRows(
    db,
    target,
    clear,
    boundary.beforeFence,
    agentJournalSubmissionKey(boundary.excludeSubmission),
    { bounded }
  ).filter((row) => !seenIds.has(String(row.item_id)))
  if (missingFallbackRows.length === 0) {
    return null
  }
  const tailConversation = tailEntries.filter(({ item }) => isConversationMessage(item))
  const tailOther = tailEntries.filter(({ item }) => !isConversationMessage(item))
  const tailConversationBytes = tailConversation.reduce((sum, entry) => sum + entry.bytes, 0)
  const fallbackBudget =
    boundary.maxReplyBytes !== undefined
      ? { remainingBytes: Math.max(0, boundary.maxReplyBytes - tailConversationBytes) }
      : undefined
  const fallbackEntries: HydratedContinuationEntry[] = []
  hydrateContinuationRows(
    db,
    [target.sessionId, target.epoch],
    missingFallbackRows,
    fallbackBudget,
    tailConversation.length,
    { onItem: (entry) => fallbackEntries.push(entry) }
  )
  const keptOther: HydratedContinuationEntry[] = []
  if (fallbackBudget) {
    let remainingForOther = Math.max(0, fallbackBudget.remainingBytes)
    for (const entry of tailOther) {
      if (entry.bytes <= remainingForOther) {
        keptOther.push(entry)
        remainingForOther -= entry.bytes
      }
    }
  } else {
    keptOther.push(...tailOther)
  }
  const merged = [...tailConversation, ...fallbackEntries, ...keptOther].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.sequenceIndex - right.sequenceIndex ||
      left.ordinal - right.ordinal
  )
  const items: AgentJournalRenderItem[] = []
  const continued: JournalContinuedPayload[] = []
  for (const entry of merged) {
    if (entry.continued) {
      continued.push({
        index: items.length,
        itemId: entry.item.itemId,
        revision: entry.item.revision,
        ...entry.continued
      })
    }
    items.push(entry.item)
  }
  return { items, continued }
}
