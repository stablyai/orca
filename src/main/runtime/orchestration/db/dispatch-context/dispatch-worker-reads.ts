// Electron-free: the records behind session-worker and bot linked-worker reads, each one snapshot on the
// orchestration reader thread (or in place for an in-memory database).
import type { OrchestrationDbConnection } from '../orchestration-db'
import {
  readWorkerAttentionInputs,
  type WorkerAttentionInput
} from '../worker-terminal/worker-terminal-attention-query'
import { listWorkerTerminalResources } from '../worker-terminal/worker-terminal-listing'
import {
  batchReadDispatchWorkerRows,
  batchResolveWorkerLineages,
  type BatchedDispatchWorkerRows
} from './batch-worker-lineage'
import type { WorkerLineage } from './worker-follow-up-lineage'

export type DispatchWorkerListing = {
  rows: ReturnType<typeof listWorkerTerminalResources>
  attention: Map<string, WorkerAttentionInput>
}

/** These Dispatches' worker rows and what their attention is projected from. */
export function readDispatchWorkerListing(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): DispatchWorkerListing {
  const rows =
    dispatchIds.length > 0
      ? listWorkerTerminalResources.call(connection, { dispatchIds: [...dispatchIds] })
      : []
  return {
    rows,
    attention: readWorkerAttentionInputs(
      connection,
      rows.map((row) => row.dispatchId)
    )
  }
}

export type WorkerLineageRows = {
  /** Each asked Dispatch's lineage; absent when its records are gone. */
  lineages: Map<string, WorkerLineage>
  /** The newest Dispatches' rows, without Task results. */
  rows: BatchedDispatchWorkerRows
}

/** Each Dispatch's lineage and its newest Dispatch's rows. */
export function readWorkerLineageRows(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): WorkerLineageRows {
  const resolved = batchResolveWorkerLineages(connection, dispatchIds)
  const lineages = new Map<string, WorkerLineage>()
  const latest = new Map<string, WorkerLineage['latest']>()
  for (const id of dispatchIds) {
    const lineage = resolved.lineages.get(id)
    if (lineage) {
      lineages.set(id, lineage)
      latest.set(lineage.latest.id, lineage.latest)
    }
  }
  // Only the newest Dispatches cross the thread boundary, not every hop of their chains.
  const rows = batchReadDispatchWorkerRows(connection, [...latest.keys()], {
    existingDispatches: latest,
    includeTaskResults: false
  })
  return { lineages, rows }
}
