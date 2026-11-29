import { deriveWorkerTerminalListState } from '../../terminal-authority/release/worker-terminal-ownership'
import type {
  WorkerDispatchListState,
  WorkerTerminalListState,
  WorkerTerminalOwnershipState,
  WorkerTerminalReleaseState
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { WorkerTerminalListingSnapshot } from './worker-terminal-listing'

export type WorkerTerminalStateRow = {
  dispatchId: string
  databaseId: number
  terminalState: WorkerTerminalListState | null
}

type WorkerTerminalInventoryParams = {
  runId?: string
  snapshot?: WorkerTerminalListingSnapshot
  terminalState?: WorkerTerminalListState
}

function buildInventoryScope(params: WorkerTerminalInventoryParams): {
  where: string[]
  values: (string | number)[]
} {
  const orderExpression = 'COALESCE(w.created_at, d.created_at)'
  const where: string[] = []
  const values: (string | number)[] = []
  if (params.runId) {
    where.push('d.run_id = ?')
    values.push(params.runId)
  }
  if (params.snapshot) {
    if ('databaseId' in params.snapshot) {
      where.push('d.rowid <= ?')
      values.push(params.snapshot.databaseId)
    } else {
      where.push(`(${orderExpression} < ? OR (${orderExpression} = ? AND d.id <= ?))`)
      values.push(params.snapshot.createdAt, params.snapshot.createdAt, params.snapshot.dispatchId)
    }
  }
  return { where, values }
}

/** With no terminal of its own left, a Dispatch whose follow-up runs in its exact process handed that terminal on; this names that follow-up. */
export const WORKER_TERMINAL_HANDED_ON_TO_SQL = `(SELECT f.id FROM dispatch_contexts f
   WHERE r.id IS NULL AND f.follow_up_of_dispatch_id = d.id
     AND f.process_incarnation = d.process_incarnation AND f.host_scope IS d.host_scope)`

export const WORKER_TERMINAL_HANDED_ON_SQL = `${WORKER_TERMINAL_HANDED_ON_TO_SQL} IS NOT NULL`

// SQL mirror of `deriveWorkerTerminalListState` in worker-terminal-ownership.ts for indexed filtering & GROUP BY counts.
const DERIVED_TERMINAL_STATE_SQL = `CASE
  WHEN r.id IS NULL THEN
    CASE
      WHEN NULLIF(COALESCE(w.agent_terminal_handle, d.assignee_handle), '') IS NOT NULL
        AND NOT (${WORKER_TERMINAL_HANDED_ON_SQL})
      THEN 'retained'
      ELSE NULL
    END
  WHEN r.release_state = 'released' THEN 'released'
  WHEN r.release_state = 'unknown' THEN 'release_unknown'
  WHEN r.release_state IN ('requested', 'releasing') THEN 'release_pending'
  WHEN r.ownership_state <> 'owned' OR r.release_state = 'retained' THEN 'retained'
  WHEN w.state IN ('succeeded', 'failed') THEN 'reclaimable'
  WHEN w.state IN ('stopped', 'abandoned') THEN 'retained'
  ELSE 'active'
END`

const RESOURCE_BACKED_STATE_PREDICATE: Record<
  Exclude<WorkerTerminalListState, 'retained'>,
  string
> = {
  released: "r.release_state = 'released'",
  release_unknown: "r.release_state = 'unknown'",
  release_pending: "r.release_state IN ('requested', 'releasing')",
  reclaimable:
    "r.release_state = 'not_requested' AND r.ownership_state = 'owned' AND w.state IN ('succeeded', 'failed')",
  active:
    "r.release_state = 'not_requested' AND r.ownership_state = 'owned' AND COALESCE(w.state, 'unsupervised') NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')"
}

const RETAINED_STATE_PREDICATE = `(
  (r.id IS NULL AND NULLIF(COALESCE(w.agent_terminal_handle, d.assignee_handle), '') IS NOT NULL AND NOT (${WORKER_TERMINAL_HANDED_ON_SQL}))
  OR (
    r.id IS NOT NULL
    AND r.release_state NOT IN ('released', 'unknown', 'requested', 'releasing')
    AND (
      r.ownership_state <> 'owned'
      OR r.release_state = 'retained'
      OR w.state IN ('stopped', 'abandoned')
    )
  )
)`

/**
 * Push selective `terminalState` filters into SQL with `LIMIT` instead of scanning all 20k+
 * `dispatch_contexts` rows into JS. Resource-backed states drive from `idx_worker_terminal_resources_release`.
 */
export function selectMatchingTerminalStateRowIds(
  this: OrchestrationDbConnection,
  where: string[],
  values: (string | number)[],
  terminalState: WorkerTerminalListState,
  limit: number | undefined
): number[] {
  const limitClause = limit === undefined ? '' : ' LIMIT ?'
  const queryValues = limit === undefined ? values : [...values, limit]
  if (terminalState !== 'retained') {
    const conditions = [RESOURCE_BACKED_STATE_PREDICATE[terminalState], ...where]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: d.rowid is an INTEGER primary rowid.
    const rows = this.db
      .prepare(
        `SELECT d.rowid AS database_id
           FROM worker_terminal_resources r
           JOIN dispatch_contexts d ON d.id = r.owner_dispatch_id
           LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
          WHERE ${conditions.join(' AND ')}
          ORDER BY d.rowid DESC${limitClause}`
      )
      .all(...queryValues) as { database_id: number }[]
    return rows.map((row) => row.database_id)
  }
  const conditions = [RETAINED_STATE_PREDICATE, ...where]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: d.rowid is an INTEGER primary rowid.
  const rows = this.db
    .prepare(
      `SELECT d.rowid AS database_id
         FROM dispatch_contexts d
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
         LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = d.id
        WHERE ${conditions.join(' AND ')}
        ORDER BY d.rowid DESC${limitClause}`
    )
    .all(...queryValues) as { database_id: number }[]
  return rows.map((row) => row.database_id)
}

/** Derive all filtering/counting through the single state machine; newest-first order supports paging. */
export function scanWorkerTerminalStates(
  this: OrchestrationDbConnection,
  where: string[],
  values: (string | number)[]
): WorkerTerminalStateRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this cast is unchanged and matches every other row cast in db/; the gate flags it only because this diff edits the ORDER BY inside its span.
  const rows = this.db
    .prepare(
      `SELECT d.id AS dispatch_id,
              d.rowid AS database_id,
              COALESCE(w.state, 'unsupervised') AS worker_state,
              CASE WHEN ${WORKER_TERMINAL_HANDED_ON_SQL} THEN NULL
                ELSE COALESCE(w.agent_terminal_handle, d.assignee_handle) END AS agent_terminal_handle,
              r.id AS resource_id, r.ownership_state, r.release_state
         FROM dispatch_contexts d
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
         LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = d.id
        ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY d.rowid DESC`
    )
    .all(...values) as {
    dispatch_id: string
    database_id: number
    worker_state: WorkerDispatchListState
    agent_terminal_handle: string | null
    resource_id: string | null
    ownership_state: WorkerTerminalOwnershipState | null
    release_state: WorkerTerminalReleaseState | null
  }[]
  return rows.map((row) => ({
    dispatchId: row.dispatch_id,
    databaseId: row.database_id,
    terminalState: deriveWorkerTerminalListState({
      workerState: row.worker_state,
      agentTerminalHandle: row.agent_terminal_handle,
      resource:
        row.resource_id === null
          ? null
          : {
              ownership_state: row.ownership_state as WorkerTerminalOwnershipState,
              release_state: row.release_state as WorkerTerminalReleaseState
            }
    })
  }))
}

export function countWorkerTerminalInventory(
  this: OrchestrationDbConnection,
  params: WorkerTerminalInventoryParams = {}
): {
  total: number
  counts: Partial<Record<WorkerTerminalListState, number>>
} {
  const { where, values } = buildInventoryScope(params)
  // Aggregate directly in SQL (<= 7 grouped rows, no ORDER BY) instead of materializing 20k+ JS rows.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DERIVED_TERMINAL_STATE_SQL emits only WorkerTerminalListState literals or NULL, and COUNT(*) is an integer.
  const grouped = this.db
    .prepare(
      `SELECT ${DERIVED_TERMINAL_STATE_SQL} AS terminal_state, COUNT(*) AS row_count
         FROM dispatch_contexts d
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
         LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = d.id
        ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
        GROUP BY terminal_state`
    )
    .all(...values) as { terminal_state: WorkerTerminalListState | null; row_count: number }[]
  const counts: Partial<Record<WorkerTerminalListState, number>> = {}
  let allRows = 0
  for (const row of grouped) {
    allRows += row.row_count
    if (row.terminal_state) {
      counts[row.terminal_state] = row.row_count
    }
  }
  return {
    total: params.terminalState ? (counts[params.terminalState] ?? 0) : allRows,
    counts
  }
}
