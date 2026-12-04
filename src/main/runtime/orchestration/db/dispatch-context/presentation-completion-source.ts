import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'
import { DISPATCH_CONTEXT_COLUMN_LIST } from '../row-column-lists'
import { dispatchCompletionEpoch } from './dispatch-completion-epoch'

export type PresentationDispatchCandidate = DispatchContextRow & { presentation_order: number }

export function isRecentPresentationDispatch(dispatch: DispatchContextRow, now: number): boolean {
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

export function readPresentationCompletions(
  { db }: OrchestrationDbConnection,
  now: number,
  deferLocalTimes = false
): PresentationDispatchCandidate[] {
  // Keep the expression-index range, with one day for offsetless ISO dates parsed in local time.
  const cutoff = new Date(now - AGENT_STATUS_STALE_AFTER_MS - 86_400_000).toISOString()
  const rows = db
    .prepare(`SELECT rowid AS presentation_order, ${DISPATCH_CONTEXT_COLUMN_LIST}
    FROM dispatch_contexts WHERE status NOT IN ('pending', 'dispatched')
      AND julianday(completed_at) >= julianday(?)`)
    .all(cutoff)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete dispatch projection plus SQLite rowid.
  return (rows as PresentationDispatchCandidate[]).filter((row) => {
    // A worker's Date parser can retain its startup time zone. Main checks offsetless times.
    const stamp = row.completed_at
    const localTime = stamp?.includes('T') && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp)
    return (deferLocalTimes && localTime) || isRecentPresentationDispatch(row, now)
  })
}
