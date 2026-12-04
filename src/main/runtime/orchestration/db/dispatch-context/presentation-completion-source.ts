import { createHash } from 'node:crypto'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  DISPATCH_CONTEXT_COLUMNS,
  selectColumns
} from '../row-column-lists'
import { dispatchCompletionEpoch } from './dispatch-completion-epoch'

export type PresentationDispatchCandidate = DispatchContextRow & { presentation_order: number }

export function isRecentPresentationDispatch(
  dispatch: Pick<DispatchContextRow, 'status' | 'completed_at'>,
  now: number
): boolean {
  const epoch = dispatchCompletionEpoch(dispatch.completed_at)
  return (
    dispatch.status !== 'pending' &&
    dispatch.status !== 'dispatched' &&
    epoch !== null &&
    now - epoch <= AGENT_STATUS_STALE_AFTER_MS
  )
}

export function readActivePresentationDispatches({
  db
}: OrchestrationDbConnection): PresentationDispatchCandidate[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete dispatch projection plus SQLite rowid.
  return db
    .prepare(`SELECT rowid AS presentation_order, ${DISPATCH_CONTEXT_COLUMN_LIST}
    FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')`)
    .all() as PresentationDispatchCandidate[]
}

export type CompletionTime = { order: number; stamp: string }

export function hasEligibleReplacement(
  value: unknown,
  now: number,
  sessions?: readonly string[]
): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const latest: unknown = JSON.parse(value)
  return (
    Array.isArray(latest) &&
    typeof latest[0] === 'string' &&
    latest[0] !== '' &&
    (!sessions || sessions.includes(latest[0])) &&
    typeof latest[1] === 'string' &&
    isRecentPresentationDispatch({ status: 'completed', completed_at: latest[1] }, now)
  )
}

export type CompletionBatch = { rows: PresentationDispatchCandidate[]; fingerprint: string }
export type CompletionRows = CompletionBatch & { localTimes: CompletionTime[] }

// Presentation never reads the stored brief. Retain the optional field in the row shape.
const COMPLETION_COLUMNS = `${selectColumns(
  DISPATCH_CONTEXT_COLUMNS.filter((column) => column !== 'brief_context'),
  'd'
)}, NULL AS brief_context`

function completionBatch(rows: PresentationDispatchCandidate[]): CompletionBatch {
  if (rows.length === 0) {
    return { rows, fingerprint: '' }
  }
  const hash = createHash('sha256')
  for (const row of rows) {
    hash.update(JSON.stringify(row))
  }
  return { rows, fingerprint: hash.digest('base64url') }
}

export function readPresentationCompletions(
  { db }: OrchestrationDbConnection,
  now: number,
  deferLocalTimes = false
): CompletionRows {
  // Keep the expression-index range, with one day for offsetless ISO dates parsed in local time.
  const oldest = now - AGENT_STATUS_STALE_AFTER_MS
  const cutoff = new Date(oldest - 86_400_000).toISOString()
  const eligible: number[] = []
  const localTimes: CompletionTime[] = []
  const times = db.prepare(`SELECT rowid AS ordinal, completed_at FROM dispatch_contexts
    WHERE status NOT IN ('pending', 'dispatched') AND julianday(completed_at) >= julianday(?)`)
  for (const { ordinal, completed_at: stamp } of times.iterate(cutoff)) {
    if (typeof ordinal !== 'number' || typeof stamp !== 'string') {
      continue
    }
    if (deferLocalTimes && stamp.includes('T') && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp)) {
      localTimes.push({ order: ordinal, stamp })
      continue
    }
    const epoch = dispatchCompletionEpoch(stamp)
    if (epoch !== null && epoch >= oldest) {
      eligible.push(ordinal)
    }
  }
  if (eligible.length === 0) {
    return { ...completionBatch([]), localTimes }
  }
  const rows = db
    .prepare(`SELECT d.rowid AS presentation_order, ${COMPLETION_COLUMNS}
    FROM json_each(?) t CROSS JOIN dispatch_contexts d ON d.rowid = t.value`)
    .all(JSON.stringify(eligible))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete dispatch projection plus SQLite rowid.
  return { ...completionBatch(rows as PresentationDispatchCandidate[]), localTimes }
}

export function hydrateLocalPresentationCompletions(
  { db }: OrchestrationDbConnection,
  times: readonly CompletionTime[]
): CompletionBatch {
  const rows = db
    .prepare(`SELECT d.rowid AS presentation_order, ${COMPLETION_COLUMNS}
    FROM json_each(?) t CROSS JOIN dispatch_contexts d ON d.rowid = json_extract(t.value, '$.order')
    WHERE d.status NOT IN ('pending', 'dispatched') AND d.completed_at = json_extract(t.value, '$.stamp')`)
    .all(JSON.stringify(times))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete dispatch projection plus SQLite rowid.
  return completionBatch(rows as PresentationDispatchCandidate[])
}
