import { WORKER_RETENTION_SOURCE_SQL } from './worker-retention'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { WORKER_TERMINAL_RESOURCE_COLUMN_LIST } from '../row-column-lists'

/** The row each Dispatch last handed on, newest like formerlyOwnedResourceIdSql; history only, never custody. */
export function readFormerlyOwnedResources(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): Map<string, WorkerTerminalResourceRow> {
  if (dispatchIds.length === 0) {
    return new Map()
  }
  // A chain shares one row, so read the pairs first and each distinct row once, not once per Dispatch.
  // json_each keeps SQL arity constant so SyncDatabase caches one prepared statement across batch sizes.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both selected columns are NOT NULL TEXT keys of the prior-owner index.
  const pairs = connection.db
    .prepare(
      `SELECT p.dispatch_id, p.resource_id FROM worker_terminal_resource_prior_owners p
         JOIN worker_terminal_resources r ON r.id = p.resource_id
        WHERE p.dispatch_id IN (SELECT value FROM json_each(?))
        ORDER BY r.updated_at ASC`
    )
    .all(JSON.stringify(dispatchIds)) as { dispatch_id: string; resource_id: string }[]
  const resourceIds = [...new Set(pairs.map((pair) => pair.resource_id))]
  if (resourceIds.length === 0) {
    return new Map()
  }
  // Explicit projection + json_each so SyncDatabase caches this statement permanently.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
  const rows = connection.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(resourceIds)) as WorkerTerminalResourceRow[]
  const rowById = new Map(rows.map((row) => [row.id, row]))
  const byDispatch = new Map<string, WorkerTerminalResourceRow>()
  for (const pair of pairs) {
    const row = rowById.get(pair.resource_id)
    if (row) {
      byDispatch.set(pair.dispatch_id, row)
    }
  }
  return byDispatch
}

/** Each Dispatch's own terminal row. */
export function readOwnedResources(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): Map<string, WorkerTerminalResourceRow> {
  if (dispatchIds.length === 0) {
    return new Map()
  }
  // Explicit projection + json_each so SyncDatabase caches this statement permanently.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
  const rows = connection.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}, ${WORKER_RETENTION_SOURCE_SQL} FROM worker_terminal_resources
         WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(dispatchIds)) as WorkerTerminalResourceRow[]
  return new Map(rows.map((row) => [row.owner_dispatch_id, row]))
}

export function getWorkerTerminalListingSnapshot(
  connection: OrchestrationDbConnection,
  runId?: string
): { databaseId: number } | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MAX(rowid) is INTEGER | NULL.
  const row = connection.db
    .prepare(
      `SELECT MAX(d.rowid) AS database_id
         FROM dispatch_contexts d
        ${runId ? 'WHERE d.run_id = ?' : ''}`
    )
    .get(...(runId ? [runId] : [])) as { database_id: number | null }
  return row.database_id === null ? null : { databaseId: row.database_id }
}

export function getWorkerTerminalOrderingKey(
  connection: OrchestrationDbConnection,
  dispatchId: string
): { createdAt: string; dispatchId: string; databaseId: number } | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selected columns are NOT NULL dispatch/rowid keys.
  const row = connection.db
    .prepare(
      `SELECT d.id AS dispatch_id, d.rowid AS database_id,
              COALESCE(w.created_at, d.created_at) AS created_at
         FROM dispatch_contexts d
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.id = ?`
    )
    .get(dispatchId) as { dispatch_id: string; created_at: string; database_id: number } | undefined
  return row
    ? { createdAt: row.created_at, dispatchId: row.dispatch_id, databaseId: row.database_id }
    : null
}
