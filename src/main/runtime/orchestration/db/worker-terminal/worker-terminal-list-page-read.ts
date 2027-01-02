// Electron-free: runs on the orchestration reader thread (or in-place for in-memory test DBs).
import type { WorkerTerminalListState } from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { countWorkerTerminalInventory } from './worker-terminal-inventory-counts'
import {
  listWorkerTerminalResources,
  WORKER_LIST_CURSOR_EXPIRED_MESSAGE,
  type WorkerTerminalListingSnapshot,
  type WorkerTerminalOrderingKey
} from './worker-terminal-listing'
import {
  getWorkerTerminalListingSnapshot,
  getWorkerTerminalOrderingKey
} from './worker-terminal-listing-resources'

export type WorkerTerminalListRow = ReturnType<typeof listWorkerTerminalResources>[number]
export type WorkerTerminalInventorySummary = {
  total: number
  counts: Partial<Record<WorkerTerminalListState, number>>
}

export type WorkerTerminalListPageReadArgs =
  | {
      mode: 'unpaged'
      runId?: string
      worktreeId?: string
      terminalState?: WorkerTerminalListState
      maxSnapshotRows: number
    }
  | {
      mode: 'v3_snapshot'
      dispatchIds: string[]
    }
  | {
      mode: 'paged'
      runId?: string
      worktreeId?: string
      terminalState?: WorkerTerminalListState
      limit: number
      maxSnapshotRows: number
      legacyCursor?: string
      snapshot?: WorkerTerminalListingSnapshot
      after?: WorkerTerminalOrderingKey
      hasCursor: boolean
      needsInventory: boolean
    }

export type WorkerTerminalListPageReadResult =
  | { kind: 'empty' }
  | { kind: 'error'; code: OrchestrationError['code']; message: string }
  | {
      kind: 'ok'
      rows: WorkerTerminalListRow[]
      snapshot?: WorkerTerminalListingSnapshot
      resolvedLegacyAfter?: WorkerTerminalOrderingKey
      inventory?: WorkerTerminalInventorySummary
    }

function summarizeRowsInventory(
  rows: readonly WorkerTerminalListRow[]
): WorkerTerminalInventorySummary {
  const counts: Partial<Record<WorkerTerminalListState, number>> = {}
  for (const row of rows) {
    if (row.terminalState) {
      counts[row.terminalState] = (counts[row.terminalState] ?? 0) + 1
    }
  }
  return { total: rows.length, counts }
}

/** Runs worker-list listing, snapshot resolution, and inventory counting inside one reader snapshot. */
export function readWorkerTerminalListPage(
  connection: OrchestrationDbConnection,
  args: WorkerTerminalListPageReadArgs
): WorkerTerminalListPageReadResult {
  if (args.mode === 'unpaged') {
    const rows = listWorkerTerminalResources(connection, {
      runId: args.runId,
      worktreeId: args.worktreeId,
      terminalState: args.terminalState,
      limit: args.maxSnapshotRows + 1
    })
    if (rows.length > args.maxSnapshotRows) {
      return {
        kind: 'error',
        code: 'worker_list_snapshot_too_large',
        message: `Legacy worker-list results support at most ${args.maxSnapshotRows} rows; update the client to use pagination.`
      }
    }
    const inventory = args.terminalState
      ? countWorkerTerminalInventory(connection, {
          runId: args.runId,
          worktreeId: args.worktreeId,
          terminalState: args.terminalState
        })
      : summarizeRowsInventory(rows)
    return { kind: 'ok', rows, inventory }
  }

  if (args.mode === 'v3_snapshot') {
    const rows = listWorkerTerminalResources(connection, { dispatchIds: args.dispatchIds })
    if (
      rows.length !== args.dispatchIds.length ||
      rows.some((row, index) => row.dispatchId !== args.dispatchIds[index])
    ) {
      return {
        kind: 'error',
        code: 'worker_list_cursor_expired',
        message: WORKER_LIST_CURSOR_EXPIRED_MESSAGE
      }
    }
    return { kind: 'ok', rows }
  }

  let snapshot = args.snapshot
  let after = args.after
  let resolvedLegacyAfter: WorkerTerminalOrderingKey | undefined
  if (args.legacyCursor) {
    const legacyKey = getWorkerTerminalOrderingKey(connection, args.legacyCursor)
    if (!legacyKey) {
      return {
        kind: 'error',
        code: 'invalid_argument',
        message: `Unknown worker-list cursor ${args.legacyCursor}.`
      }
    }
    const liveSnapshot = getWorkerTerminalListingSnapshot(connection, args.runId)
    if (!liveSnapshot) {
      return { kind: 'empty' }
    }
    snapshot = liveSnapshot
    after = legacyKey
    resolvedLegacyAfter = legacyKey
  } else if (!snapshot) {
    const liveSnapshot = getWorkerTerminalListingSnapshot(connection, args.runId)
    if (!liveSnapshot) {
      return { kind: 'empty' }
    }
    snapshot = liveSnapshot
  }

  const fetchLimit =
    !args.hasCursor && (args.terminalState || args.worktreeId)
      ? args.maxSnapshotRows + 1
      : args.limit + 1
  let rows: WorkerTerminalListRow[]
  try {
    rows = listWorkerTerminalResources(connection, {
      runId: args.runId,
      worktreeId: args.worktreeId,
      terminalState: args.terminalState,
      snapshot,
      after,
      limit: fetchLimit
    })
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return { kind: 'error', code: error.code, message: error.message }
    }
    throw error
  }

  const isFilteredFirstPageSnapshot =
    !args.hasCursor && Boolean(args.terminalState || args.worktreeId) && 'databaseId' in snapshot
  if (isFilteredFirstPageSnapshot && rows.length > args.maxSnapshotRows) {
    return {
      kind: 'error',
      code: 'worker_list_snapshot_too_large',
      message: `Filtered worker-list snapshots support at most ${args.maxSnapshotRows} rows.`
    }
  }
  const willPinFilteredSnapshot = isFilteredFirstPageSnapshot && rows.length > args.limit
  let inventory: WorkerTerminalInventorySummary | undefined
  if (willPinFilteredSnapshot && args.worktreeId && !args.terminalState) {
    // The reader already selected every pinned row. A later count can see different states.
    inventory = summarizeRowsInventory(rows)
  } else if (args.needsInventory && !willPinFilteredSnapshot) {
    inventory =
      !args.hasCursor && !args.terminalState && rows.length <= args.limit
        ? summarizeRowsInventory(rows)
        : countWorkerTerminalInventory(connection, {
            runId: args.runId,
            worktreeId: args.worktreeId,
            terminalState: args.terminalState,
            snapshot
          })
  }
  return {
    kind: 'ok',
    rows,
    snapshot,
    ...(resolvedLegacyAfter ? { resolvedLegacyAfter } : {}),
    ...(inventory ? { inventory } : {})
  }
}
