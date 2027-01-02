import type { z } from 'zod'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { decodeWorkerListCursor, type WorkerListCursor } from './fleet/worker-list-cursor'
import {
  createWorkerListSnapshot,
  ORCHESTRATION_WORKER_LIST_SNAPSHOT_MAX_ROWS,
  pinWorkerListSnapshot
} from './fleet/worker-list-snapshot-store'
import { withRemoteWorkerRows } from '../../../../orchestration/federation/remote-owned/remote-owned-reads'
import { WorkerListParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-release-schemas-params'
import {
  projectWorkerListPage,
  projectWorkerListPageWithFilteredSnapshot
} from './worker-list-page'

export const emptyWorkerListPage = (limit: number) => ({
  workers: [],
  counts: {},
  page: { limit, total: 0, hasMore: false, nextCursor: null }
})

/** Why: an empty list for a mistyped Run reads as "no workers". */
export function assertListedRunExists(db: OrchestrationDb, runId: string | undefined): void {
  if (runId && !db.runs.getRunRaw(runId)) {
    throw new OrchestrationError('run_not_found', `Run ${runId} was not found.`)
  }
}

export const ORCHESTRATION_WORKER_LIST_METHOD = defineOrchestrationMethod({
  name: 'orchestration.workerList',
  access: { kind: 'reads', server: 'on', targets: { run: 'run' }, collection: true },
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkerListParams,
  handler: async (params, { runtime }) => {
    assertListedRunExists(runtime.parts.orchestration.getOrchestrationDb(), params.run)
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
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
  if (
    cursor &&
    cursor.version !== 3 &&
    cursor.inventory &&
    ((cursor.inventory.runId ?? undefined) !== params.run ||
      (cursor.inventory.worktreeId ?? undefined) !== params.worktreeId ||
      (cursor.inventory.terminalState ?? undefined) !== params.terminalState)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'A worker-list cursor must be reused with the same Run, workspace, and terminal-state filter.'
    )
  }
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
    const snapshotId = createWorkerListSnapshot(runtime, {
      runId: params.run,
      worktreeId: params.worktreeId,
      terminalState: params.terminalState,
      databaseId: snapshot.databaseId,
      dispatchIds: rows.map((row) => row.dispatchId),
      ...(read.inventory && !params.terminalState
        ? { terminalStateCounts: read.inventory.counts }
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
