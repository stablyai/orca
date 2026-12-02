import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalContinuedPayload } from './journal-reads'
import { hasJournalStoredOutput } from './journal-stored-output'
import { fitOversizedItemToBudget } from './journal-sql-continuation-payload'
import {
  resolveInlineContinuationItem,
  resolveStoredContinuationItem
} from './journal-stored-output-continuation'

export type HydratedContinuationEntry = {
  item: AgentJournalRenderItem
  bytes: number
  continued: Pick<JournalContinuedPayload, 'field' | 'bytes'> | null
  sequence: number
  sequenceIndex: number
  ordinal: number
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
  if (budget && prior > 0 && budget.remainingBytes <= 2) {
    return { items, continued, budgeted: true, truncated: true }
  }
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
      // Hydration can append journal_text_tail or item_owner_json, so measure the hydrated item whenever it diverged.
      itemBytes = Buffer.byteLength(stored || item !== parsed ? JSON.stringify(item) : json, 'utf8')
      const framingBytes = prior + items.length === 0 ? 2 : 1
      if (prior + items.length === 0 && itemBytes + framingBytes > budget.remainingBytes) {
        trimmed = fitOversizedItemToBudget(item, Math.max(0, budget.remainingBytes - framingBytes))
        if (trimmed) {
          itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8')
        }
      }
      if (!consumeBudget(budget, itemBytes + framingBytes, prior + items.length > 0)) {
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
    if (budget && budget.remainingBytes <= 2) {
      budgeted = true
      truncated = true
      break
    }
  }
  return { items, continued, budgeted, truncated }
}
