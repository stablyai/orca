import type { z } from 'zod'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type { WorkerTerminalListState } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { WorkerTerminalInventorySummary } from '../../../../orchestration/db/worker-terminal/worker-terminal-list-page-read'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import {
  decodeWorkerListCursor,
  encodeWorkerListCursor,
  type WorkerListCursor,
  type WorkerListInventory
} from './fleet/worker-list-cursor'
import {
  createWorkerListSnapshot,
  ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS,
  pinWorkerListSnapshot
} from './fleet/worker-list-snapshot-store'
import { projectWorkerListFleet, type WorkerListPageParams } from './fleet/worker-list-projection'
import { exposeWorkerTerminalResource } from './release/worker-terminal-resource-presentation'
import { withRemoteWorkerRows } from '../../../../orchestration/federation/remote-owned/remote-owned-reads'
import {
  WORKER_TERMINAL_LIST_STATES,
  WorkerListParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-release-schemas-params'

export const emptyWorkerListPage = (limit: number) => ({
  workers: [],
  counts: {},
  page: { limit, total: 0, hasMore: false, nextCursor: null }
})

export const ORCHESTRATION_WORKER_LIST_METHOD = defineOrchestrationMethod({
  name: 'orchestration.workerList',
  access: { kind: 'reads', server: 'on', targets: { run: 'run' }, collection: true },
  permission: 'workspace',
  share: 'not-shared',
  params: WorkerListParams,
  handler: async (params, { runtime }) => {
    const page = await listLocalWorkerPage(runtime, params)
    const paged =
      params.paginate === true || params.limit !== undefined || params.cursor !== undefined
    // Remote rows get their own page limit, since later pages hold only local rows; an unpaged list keeps its cap.
    const remoteRows = paged
      ? (params.limit ?? ORCHESTRATION_FLEET_PAGE_MAX)
      : ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS - page.workers.length
    return await withRemoteWorkerRows(runtime, params, page, remoteRows)
  }
})

async function listLocalWorkerPage(
  runtime: OrcaRuntimeService,
  params: z.infer<typeof WorkerListParams>
) {
  const db = runtime.getOrchestrationDb()
  const paginationRequested =
    params.paginate === true || params.limit !== undefined || params.cursor !== undefined
  if (!paginationRequested) {
    const read = await orchestrationReader().read(db, 'workerTerminalListPage', {
      mode: 'unpaged',
      runId: params.run,
      worktreeId: params.worktreeId,
      terminalState: params.terminalState,
      maxSnapshotRows: ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS
    })
    if (read.kind === 'error') {
      throw new OrchestrationError(read.code, read.message)
    }
    if (read.kind === 'empty') {
      return emptyWorkerListPage(ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS)
    }
    return projectWorkerListPage({
      runtime,
      params,
      limit: ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS,
      rows: read.rows,
      snapshotCursor: null,
      completeProjection: true,
      prefetchedInventory: read.inventory
    })
  }
  const limit = params.limit ?? ORCHESTRATION_FLEET_PAGE_MAX
  let cursor: WorkerListCursor | null = params.cursor ? decodeWorkerListCursor(params.cursor) : null
  if (cursor?.version === 3) {
    // Pin the v3 snapshot before awaiting the off-main reader so concurrent filtered listings
    // cannot evict it from the bounded store while the database read is in flight.
    const pinnedSnapshot = pinWorkerListSnapshot(runtime, cursor.snapshot.id, {
      runId: params.run,
      worktreeId: params.worktreeId,
      terminalState: params.terminalState
    })
    try {
      const rows = await readSnapshotRows(db, pinnedSnapshot.snapshot, cursor, limit)
      return await projectWorkerListPageWithFilteredSnapshot(
        { runtime, params, limit, rows, snapshotCursor: cursor },
        pinnedSnapshot.snapshot
      )
    } finally {
      pinnedSnapshot.release()
    }
  }
  const carried = cursor?.inventory
  const needsInventory = !(
    carried &&
    carried.runId === params.run &&
    carried.worktreeId === params.worktreeId &&
    carried.terminalState === params.terminalState
  )
  const read = await orchestrationReader().read(db, 'workerTerminalListPage', {
    mode: 'paged',
    runId: params.run,
    worktreeId: params.worktreeId,
    terminalState: params.terminalState,
    limit,
    maxSnapshotRows: ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS,
    legacyCursor: params.cursor && !cursor ? params.cursor : undefined,
    snapshot: cursor?.snapshot,
    after: cursor?.after,
    hasCursor: Boolean(cursor || params.cursor),
    needsInventory
  })
  if (read.kind === 'error') {
    throw new OrchestrationError(read.code, read.message)
  }
  if (read.kind === 'empty' || !read.snapshot) {
    return emptyWorkerListPage(limit)
  }
  if (read.resolvedLegacyAfter && 'databaseId' in read.snapshot) {
    cursor = { version: 2, snapshot: read.snapshot, after: read.resolvedLegacyAfter }
  }
  const { snapshot, rows } = read
  if (
    !cursor &&
    (params.terminalState || params.worktreeId) &&
    'databaseId' in snapshot &&
    rows.length > limit
  ) {
    const pinnedInventory =
      read.inventory ??
      (params.worktreeId && !params.terminalState
        ? db.countWorkerTerminalInventory({
            runId: params.run,
            worktreeId: params.worktreeId,
            terminalState: params.terminalState,
            snapshot
          })
        : undefined)
    const snapshotId = createWorkerListSnapshot(runtime, {
      runId: params.run,
      worktreeId: params.worktreeId,
      terminalState: params.terminalState,
      databaseId: snapshot.databaseId,
      dispatchIds: rows.map((row) => row.dispatchId),
      ...(pinnedInventory && !params.terminalState
        ? { terminalStateCounts: pinnedInventory.counts }
        : {})
    })
    return projectWorkerListPage({
      runtime,
      params,
      limit,
      rows,
      snapshotCursor: { version: 3, snapshot: { id: snapshotId }, offset: 0 }
    })
  }
  return projectWorkerListPage({
    runtime,
    params,
    limit,
    rows,
    snapshotCursor: cursor,
    snapshot,
    prefetchedInventory: read.inventory
  })
}

async function readSnapshotRows(
  db: OrchestrationDb,
  stored: ReturnType<typeof pinWorkerListSnapshot>['snapshot'],
  cursor: Extract<WorkerListCursor, { version: 3 }>,
  limit: number
) {
  const dispatchIds = stored.dispatchIds.slice(cursor.offset, cursor.offset + limit + 1)
  const read = await orchestrationReader().read(db, 'workerTerminalListPage', {
    mode: 'v3_snapshot',
    dispatchIds
  })
  if (read.kind === 'error') {
    throw new OrchestrationError(read.code, read.message)
  }
  return read.kind === 'ok' ? read.rows : []
}

type WorkerListPageArgs = {
  runtime: OrcaRuntimeService
  params: WorkerListPageParams
  limit: number
  rows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>
  snapshotCursor: WorkerListCursor | null
  snapshot?: Exclude<WorkerListCursor, { version: 3 }>['snapshot']
  completeProjection?: boolean
  prefetchedInventory?: WorkerTerminalInventorySummary
}

async function projectWorkerListPage(args: WorkerListPageArgs) {
  const pinnedSnapshot =
    args.snapshotCursor?.version === 3
      ? pinWorkerListSnapshot(args.runtime, args.snapshotCursor.snapshot.id, {
          runId: args.params.run,
          worktreeId: args.params.worktreeId,
          terminalState: args.params.terminalState
        })
      : null
  try {
    return await projectWorkerListPageWithFilteredSnapshot(args, pinnedSnapshot?.snapshot ?? null)
  } finally {
    pinnedSnapshot?.release()
  }
}

async function projectWorkerListPageWithFilteredSnapshot(
  args: WorkerListPageArgs,
  filteredSnapshot: ReturnType<typeof pinWorkerListSnapshot>['snapshot'] | null
) {
  const { runtime, params, limit, rows, snapshotCursor } = args
  const db = runtime.getOrchestrationDb()
  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const fleet = await projectWorkerListFleet(runtime, pageRows, {
    limit,
    completeProjection: args.completeProjection,
    includeRemote: params.includeRemote,
    includeModelWait: true
  })
  // Derive totals and counts from the same pinned membership; live filter scans can count rows the cursor cannot reach.
  const pinnedCount = filteredSnapshot?.dispatchIds.length
  const carried = snapshotCursor?.version === 3 ? undefined : snapshotCursor?.inventory
  const inventory: WorkerListInventory =
    pinnedCount !== undefined && (params.terminalState || params.worktreeId)
      ? {
          total: pinnedCount,
          counts: params.terminalState
            ? { [params.terminalState]: pinnedCount }
            : (filteredSnapshot?.terminalStateCounts ?? {}),
          ...(params.run ? { runId: params.run } : {}),
          ...(params.worktreeId ? { worktreeId: params.worktreeId } : {}),
          ...(params.terminalState ? { terminalState: params.terminalState } : {})
        }
      : carried &&
          carried.runId === params.run &&
          carried.worktreeId === params.worktreeId &&
          carried.terminalState === params.terminalState
        ? carried
        : {
            ...(args.prefetchedInventory ??
              db.countWorkerTerminalInventory({
                runId: params.run,
                worktreeId: params.worktreeId,
                terminalState: params.terminalState,
                snapshot: args.snapshot
              })),
            ...(params.run ? { runId: params.run } : {}),
            ...(params.worktreeId ? { worktreeId: params.worktreeId } : {}),
            ...(params.terminalState ? { terminalState: params.terminalState } : {})
          }
  const nextRow = pageRows.at(-1)
  fleet.page = {
    limit,
    total: inventory.total,
    hasMore,
    nextCursor:
      hasMore && nextRow
        ? snapshotCursor?.version === 3
          ? encodeWorkerListCursor({
              ...snapshotCursor,
              offset: snapshotCursor.offset + pageRows.length
            })
          : encodeWorkerListCursor(
              args.snapshot && 'databaseId' in args.snapshot
                ? {
                    version: 2,
                    snapshot: args.snapshot,
                    after: {
                      createdAt: nextRow.createdAt,
                      dispatchId: nextRow.dispatchId,
                      databaseId: nextRow.databaseId
                    },
                    inventory
                  }
                : {
                    version: 1,
                    snapshot: args.snapshot!,
                    after: {
                      createdAt: nextRow.createdAt,
                      dispatchId: nextRow.dispatchId,
                      databaseId: nextRow.databaseId
                    },
                    inventory
                  }
            )
        : null
  }
  const rowsByDispatchId = new Map(pageRows.map((row) => [row.dispatchId, row]))
  const workers = fleet.workers.map((projection) => {
    const row = rowsByDispatchId.get(projection.dispatchId)!
    return {
      dispatchId: row.dispatchId,
      taskId: row.taskId,
      runId: row.runId,
      workerState: row.workerState,
      dispatchStatus: row.dispatchStatus,
      agentTerminalHandle: row.agentTerminalHandle,
      terminalState: row.terminalState,
      coordinatedFrom: row.coordinatedFrom,
      resource: row.resource ? exposeWorkerTerminalResource(row.resource) : null,
      // Emit only derived ownership; resource identity/release fields already live on the row.
      projection: {
        ...projection,
        resource:
          projection.resource.state === 'absent'
            ? projection.resource
            : { state: projection.resource.state }
      }
    }
  })
  const counts = Object.fromEntries(
    WORKER_TERMINAL_LIST_STATES.flatMap((state) =>
      inventory.counts[state] ? [[state, inventory.counts[state]]] : []
    )
  ) as Partial<Record<WorkerTerminalListState, number>>
  return {
    workers,
    counts,
    page: fleet.page,
    // Mark truncation explicitly; hasMore alone can look complete to row-scanning clients.
    ...(hasMore
      ? {
          warnings: [
            `Showing ${pageRows.length} of ${inventory.total} Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.`
          ]
        }
      : {}),
    ...(fleet.hostErrors.length ? { partialHostErrors: fleet.hostErrors } : {})
  }
}
