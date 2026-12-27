// Electron-free batched readers for worker lineages and dispatch-worker snapshots.
// Replaces per-dispatch N+1 point queries with constant-arity `json_each(?)` and recursive CTEs
// while feeding the exact existing `resolveWorkerLineageFacts` pure logic.
import type { OrchestrationDbConnection } from '../orchestration-db'
import type {
  DispatchContextRow,
  FederatedDispatchRow,
  TaskRow,
  WorkerDispatchRow
} from '../orchestration-records'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  FEDERATED_DISPATCH_COLUMN_LIST,
  selectColumns,
  TASK_COLUMNS,
  WORKER_DISPATCH_COLUMN_LIST,
  WORKER_TERMINAL_RESOURCE_COLUMN_LIST
} from '../row-column-lists'
import { CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL } from '../worker-terminal/worker-terminal-resource-selection'
import type { WorkerLineage } from './worker-follow-up-lineage'
import { resolveWorkerLineageFacts } from './worker-follow-up-plan'
import { DISPATCH_WORKER_RESULT_SQL, ownsTurnFailure } from './dispatch-worker-result'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { workerResultSummary } from '../../../../../shared/orchestration-session-workers'

const TASK_COLUMN_LIST = selectColumns(TASK_COLUMNS)
const TASK_STATE_COLUMN_LIST = TASK_COLUMNS.map((col) =>
  col === 'result' ? 'NULL AS result' : col
).join(', ')

const RECURSIVE_CHAIN_SQL = `WITH RECURSIVE chain(id) AS (
  SELECT value FROM json_each(?)
  UNION
  SELECT d.follow_up_of_dispatch_id
    FROM dispatch_contexts d
    JOIN chain c ON d.id = c.id
   WHERE d.follow_up_of_dispatch_id IS NOT NULL
  UNION
  SELECT f.id
    FROM dispatch_contexts f
    JOIN chain c ON f.follow_up_of_dispatch_id = c.id
)
SELECT ${DISPATCH_CONTEXT_COLUMN_LIST}
  FROM dispatch_contexts
 WHERE id IN (SELECT id FROM chain)`

const OWNED_RESOURCES_SQL = `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}
  FROM worker_terminal_resources
 WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))`

const FORMER_OWNER_PAIRS_SQL = `SELECT p.dispatch_id, p.resource_id
  FROM worker_terminal_resource_prior_owners p
  JOIN worker_terminal_resources r ON r.id = p.resource_id
 WHERE p.dispatch_id IN (SELECT value FROM json_each(?))
 ORDER BY r.updated_at DESC`

const RESOURCES_BY_ID_SQL = `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}
  FROM worker_terminal_resources
 WHERE id IN (SELECT value FROM json_each(?))`

const DISPATCHES_BY_ID_SQL = `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST}
  FROM dispatch_contexts
 WHERE id IN (SELECT value FROM json_each(?))`

const TASKS_BY_ID_SQL = `SELECT ${TASK_COLUMN_LIST}
  FROM tasks
 WHERE id IN (SELECT value FROM json_each(?))`
const TASKS_WITHOUT_RESULT_BY_ID_SQL = `SELECT ${TASK_STATE_COLUMN_LIST}
  FROM tasks
 WHERE id IN (SELECT value FROM json_each(?))`

const WORKER_DISPATCHES_BY_ID_SQL = `SELECT ${WORKER_DISPATCH_COLUMN_LIST}
  FROM worker_dispatches
 WHERE dispatch_id IN (SELECT value FROM json_each(?))`

const FEDERATED_DISPATCHES_BY_ID_SQL = `SELECT ${FEDERATED_DISPATCH_COLUMN_LIST}
  FROM federated_dispatches
 WHERE dispatch_id IN (SELECT value FROM json_each(?))`

const CURRENT_RESOURCES_BY_HANDLE_SQL = `SELECT ${selectColumns(
  WORKER_TERMINAL_RESOURCE_COLUMN_LIST.split(', '),
  'r'
)}
  FROM json_each(?) AS h
  JOIN worker_terminal_resources r ON r.rowid = (
    SELECT rowid FROM worker_terminal_resources
     WHERE terminal_handle = h.value
     ${CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL}
  )`

const DISPATCH_RESULTS_BY_ID_SQL = `SELECT d.id, ${DISPATCH_WORKER_RESULT_SQL} AS result
  FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
  WHERE d.id IN (SELECT value FROM json_each(?))`

// Project only structured report subjects in SQLite so large report bodies never cross into JS or IPC.
const COMPACT_DISPATCH_RESULTS_BY_ID_SQL = `WITH resolved AS (
  SELECT d.id, ${DISPATCH_WORKER_RESULT_SQL} AS raw
    FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
   WHERE d.id IN (SELECT value FROM json_each(?))
)
SELECT id,
  CASE
    WHEN raw IS NOT NULL AND json_valid(raw) AND json_type(raw) = 'object'
      THEN json_type(raw, '$.subject')
    ELSE NULL
  END AS subject_type,
  CASE
    WHEN raw IS NOT NULL AND json_valid(raw) AND json_type(raw) = 'object'
      AND json_type(raw, '$.subject') IN ('text', 'integer', 'real', 'array', 'object')
      THEN CASE WHEN json_type(raw, '$.subject') = 'integer'
        THEN CAST(json_extract(raw, '$.subject') AS TEXT)
        ELSE json_extract(raw, '$.subject') END
    ELSE NULL
  END AS subject_value,
  CASE
    WHEN raw IS NOT NULL AND json_valid(raw) AND json_type(raw) = 'object'
      AND json_type(raw, '$.subject') IS NOT NULL
      THEN NULL
    ELSE raw
  END AS plain_result
  FROM resolved`

/**
 * Batch-resolves worker lineages for many Dispatches using a recursive CTE for follow-up chains
 * plus batched owned/formerly-owned resource lookups, then feeds the exact `resolveWorkerLineageFacts`.
 */
export function batchResolveWorkerLineages(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[],
  cache?: Map<string, WorkerLineage>
): {
  lineages: Map<string, WorkerLineage>
  dispatches: Map<string, DispatchContextRow>
} {
  const lineages = cache ?? new Map<string, WorkerLineage>()
  const dispatches = new Map<string, DispatchContextRow>()
  const followUps = new Map<string, DispatchContextRow>()
  const ownedResources = new Map<string, WorkerTerminalResourceRow>()
  const formerResources = new Map<string, WorkerTerminalResourceRow>()
  const fetchedIds = new Set<string>()

  let frontier = [...new Set(dispatchIds)].filter((id) => !lineages.has(id))
  while (frontier.length > 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow.
    const chainRows = connection.db
      .prepare(RECURSIVE_CHAIN_SQL)
      .all(JSON.stringify(frontier)) as DispatchContextRow[]
    for (const id of frontier) {
      fetchedIds.add(id)
    }
    const newlyDiscovered: string[] = []
    for (const row of chainRows) {
      if (!dispatches.has(row.id)) {
        dispatches.set(row.id, row)
        newlyDiscovered.push(row.id)
      }
      fetchedIds.add(row.id)
      if (row.follow_up_of_dispatch_id) {
        followUps.set(row.follow_up_of_dispatch_id, row)
      }
    }
    if (newlyDiscovered.length === 0) {
      break
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
    const ownedRows = connection.db
      .prepare(OWNED_RESOURCES_SQL)
      .all(JSON.stringify(newlyDiscovered)) as WorkerTerminalResourceRow[]
    for (const row of ownedRows) {
      ownedResources.set(row.owner_dispatch_id, row)
    }
    const unowned = newlyDiscovered.filter((id) => !ownedResources.has(id))
    const nextFrontier = new Set<string>()
    if (unowned.length > 0) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both columns are NOT NULL TEXT keys of the prior-owner table.
      const pairs = connection.db.prepare(FORMER_OWNER_PAIRS_SQL).all(JSON.stringify(unowned)) as {
        dispatch_id: string
        resource_id: string
      }[]
      const newestResourceIdByDispatch = new Map<string, string>()
      for (const pair of pairs) {
        if (!newestResourceIdByDispatch.has(pair.dispatch_id)) {
          newestResourceIdByDispatch.set(pair.dispatch_id, pair.resource_id)
        }
      }
      const distinctResourceIds = [...new Set(newestResourceIdByDispatch.values())]
      if (distinctResourceIds.length > 0) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
        const formerRows = connection.db
          .prepare(RESOURCES_BY_ID_SQL)
          .all(JSON.stringify(distinctResourceIds)) as WorkerTerminalResourceRow[]
        const byId = new Map(formerRows.map((row) => [row.id, row]))
        for (const [dispatchId, resourceId] of newestResourceIdByDispatch) {
          const resource = byId.get(resourceId)
          if (resource) {
            formerResources.set(dispatchId, resource)
            // Custody transferred via `worker-start --terminal` without follow_up_of_dispatch_id.
            if (!fetchedIds.has(resource.owner_dispatch_id)) {
              nextFrontier.add(resource.owner_dispatch_id)
            }
          }
        }
      }
    }
    frontier = [...nextFrontier]
  }

  const facts = {
    dispatch: (id: string) => dispatches.get(id),
    ownedResource: (id: string) => ownedResources.get(id),
    formerResource: (id: string) => formerResources.get(id),
    followUp: (id: string) => followUps.get(id)
  }
  for (const id of dispatchIds) {
    resolveWorkerLineageFacts(facts, id, lineages)
  }
  return { lineages, dispatches }
}

export type BatchedDispatchWorkerRows = {
  dispatches: Map<string, DispatchContextRow>
  tasks: Map<string, TaskRow>
  /** Pre-projected Task titles when `compactTasks` omitted full `spec` across the worker thread boundary. */
  taskTitles?: Map<string, string | null>
  /** Pre-clipped Task result summaries when `compactTasks` omitted full `result` across the worker thread boundary. */
  taskSummaries?: Map<string, string | null>
  workerDispatches: Map<string, WorkerDispatchRow>
  federatedDispatches: Map<string, FederatedDispatchRow>
  resourcesByHandle: Map<string, WorkerTerminalResourceRow>
}

export function batchReadDispatchWorkerRows(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[],
  options: {
    existingDispatches?: ReadonlyMap<string, DispatchContextRow>
    extraTaskIds?: readonly string[]
    structuredHandlesToFetch?: readonly string[]
    includeTaskResults?: boolean
    /** Clip `spec` and `result` on the reader thread so large reports never cross MessagePort. */
    compactTasks?: boolean
  } = {}
): BatchedDispatchWorkerRows {
  const uniqueIds = [...new Set(dispatchIds)]
  const dispatches = new Map<string, DispatchContextRow>(options.existingDispatches)
  const missingDispatchIds = uniqueIds.filter((id) => !dispatches.has(id))
  if (missingDispatchIds.length > 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow.
    const rows = connection.db
      .prepare(DISPATCHES_BY_ID_SQL)
      .all(JSON.stringify(missingDispatchIds)) as DispatchContextRow[]
    for (const row of rows) {
      dispatches.set(row.id, row)
    }
  }

  const taskIds = new Set<string>(options.extraTaskIds ?? [])
  for (const id of uniqueIds) {
    const taskId = dispatches.get(id)?.task_id
    if (taskId) {
      taskIds.add(taskId)
    }
  }
  const tasks = new Map<string, TaskRow>()
  const taskTitles = options.compactTasks ? new Map<string, string | null>() : undefined
  const taskSummaries =
    options.compactTasks && options.includeTaskResults !== false
      ? new Map<string, string | null>()
      : undefined
  if (taskIds.size > 0) {
    const sql =
      options.includeTaskResults === false ? TASKS_WITHOUT_RESULT_BY_ID_SQL : TASKS_BY_ID_SQL
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TASK_COLUMN_LIST names every column of TaskRow.
    const rows = connection.db.prepare(sql).all(JSON.stringify([...taskIds])) as TaskRow[]
    for (const row of rows) {
      if (options.compactTasks) {
        const display = buildOrchestrationTaskDisplayMetadata({
          spec: row.spec,
          taskTitle: row.task_title,
          displayName: row.display_name
        })
        taskTitles!.set(row.id, display.taskTitle || display.displayName || null)
        if (taskSummaries && row.result !== null && !ownsTurnFailure(row.result)) {
          taskSummaries.set(row.id, row.result ? workerResultSummary(row.result) : null)
        }
        tasks.set(row.id, { ...row, spec: '', result: null })
      } else {
        tasks.set(row.id, row)
      }
    }
  }

  const workerDispatches = new Map<string, WorkerDispatchRow>()
  const federatedDispatches = new Map<string, FederatedDispatchRow>()
  if (uniqueIds.length > 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_DISPATCH_COLUMN_LIST names every column of WorkerDispatchRow.
    const durableRows = connection.db
      .prepare(WORKER_DISPATCHES_BY_ID_SQL)
      .all(JSON.stringify(uniqueIds)) as WorkerDispatchRow[]
    for (const row of durableRows) {
      workerDispatches.set(row.dispatch_id, row)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FEDERATED_DISPATCH_COLUMN_LIST names every column of FederatedDispatchRow.
    const federatedRows = connection.db
      .prepare(FEDERATED_DISPATCHES_BY_ID_SQL)
      .all(JSON.stringify(uniqueIds)) as FederatedDispatchRow[]
    for (const row of federatedRows) {
      federatedDispatches.set(row.dispatch_id, row)
    }
  }

  const resourcesByHandle = new Map<string, WorkerTerminalResourceRow>()
  const handles = [...new Set(options.structuredHandlesToFetch ?? [])]
  if (handles.length > 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
    const rows = connection.db
      .prepare(CURRENT_RESOURCES_BY_HANDLE_SQL)
      .all(JSON.stringify(handles)) as WorkerTerminalResourceRow[]
    for (const row of rows) {
      resourcesByHandle.set(row.terminal_handle, row)
    }
  }

  return {
    dispatches,
    tasks,
    ...(taskTitles ? { taskTitles } : {}),
    ...(taskSummaries ? { taskSummaries } : {}),
    workerDispatches,
    federatedDispatches,
    resourcesByHandle
  }
}

export function batchReadDispatchResults(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): Map<string, string | null> {
  const unique = [...new Set(dispatchIds)]
  const results = new Map<string, string | null>()
  if (unique.length === 0) {
    return results
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: id and both result source columns are TEXT.
  const rows = connection.db.prepare(DISPATCH_RESULTS_BY_ID_SQL).all(JSON.stringify(unique)) as {
    id: string
    result: string | null
  }[]
  for (const row of rows) {
    results.set(row.id, row.result)
  }
  return results
}

export type CompactDispatchResultRow = {
  subjectType: string | null
  subjectValue: string | number | null
  plainResult: string | null
}

export function batchReadCompactDispatchResults(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): Map<string, CompactDispatchResultRow> {
  const unique = [...new Set(dispatchIds)]
  const results = new Map<string, CompactDispatchResultRow>()
  if (unique.length === 0) {
    return results
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite json_type returns TEXT/NULL, json_extract returns TEXT/REAL/INTEGER/NULL for the filtered types, and plain_result is TEXT/NULL.
  const rows = connection.db
    .prepare(COMPACT_DISPATCH_RESULTS_BY_ID_SQL)
    .all(JSON.stringify(unique)) as {
    id: string
    subject_type: string | null
    subject_value: string | number | null
    plain_result: string | null
  }[]
  for (const row of rows) {
    results.set(row.id, {
      subjectType: row.subject_type,
      subjectValue: row.subject_value,
      plainResult: row.plain_result
    })
  }
  return results
}
