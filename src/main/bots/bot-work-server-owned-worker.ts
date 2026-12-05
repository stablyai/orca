// A worker a paired server runs as its own (worker-start --on): known here only by this Orca's
// record of it, as worker-show reads it, never by a call there.
import { buildOrchestrationTaskDisplayMetadata } from '../../shared/orchestration/orchestration-task-display'
import type { OrchestrationSessionWorkerState } from '../../shared/orchestration-session-workers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { remoteServerName } from '../runtime/orchestration/federation/remote-owned/remote-owned-reads'
import type { BotWorkWorker } from './bot-work-types'

type ServerOwnedRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
>

type ServerOwnedWorkerRow = Pick<
  RemoteDispatchRow,
  | 'dispatch_id'
  | 'environment_id'
  | 'task_id'
  | 'status'
  | 'worker_state'
  | 'agent'
  | 'task_settled_here'
  | 'progress_note'
  | 'progress_updated_at'
  | 'created_at'
  | 'updated_at'
  | 'worktree_id'
> & {
  root: string
  spec: string | null
  task_title: string | null
  display_name: string | null
  link_state: string | null
  server_name: string | null
}

// Each asked Dispatch as its newest follow-up there, as far as the server's queue told this Orca, in
// one query. A follow-up's Task lives only on the server: it keeps the Task of the work it continues.
const SERVER_OWNED_WORKERS_SQL = `WITH RECURSIVE lineage(root, dispatch_id, depth, seq) AS (
    SELECT r.dispatch_id, r.dispatch_id, 0, r.rowid FROM remote_dispatches r
    WHERE r.dispatch_id IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT lineage.root, r.dispatch_id, lineage.depth + 1, r.rowid
    FROM lineage JOIN remote_dispatches r ON r.follow_up_of = lineage.dispatch_id
    WHERE lineage.depth < 64
  ),
  newest AS (
    SELECT root, dispatch_id FROM (
      SELECT root, dispatch_id,
        ROW_NUMBER() OVER (PARTITION BY root ORDER BY depth DESC, seq DESC) AS position
      FROM lineage
    ) WHERE position = 1
  )
  SELECT n.root, r.dispatch_id, r.environment_id, r.task_id, r.status,
  r.worker_state, r.agent, r.task_settled_here, r.progress_note, r.progress_updated_at,
  r.created_at, r.updated_at, r.worktree_id,
  CASE WHEN t.id IS NULL THEN rt.spec ELSE t.spec END AS spec,
  CASE WHEN t.id IS NULL THEN rt.task_title ELSE t.task_title END AS task_title,
  CASE WHEN t.id IS NULL THEN rt.display_name ELSE t.display_name END AS display_name,
  l.state AS link_state, l.server_name
  FROM newest n
  JOIN remote_dispatches r ON r.dispatch_id = n.dispatch_id
  JOIN remote_dispatches first ON first.dispatch_id = n.root
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN tasks rt ON rt.id = first.task_id
  LEFT JOIN remote_run_links l ON l.conversation_id = r.conversation_id`

function workerState(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state'>,
  reporting: boolean
): OrchestrationSessionWorkerState {
  if (!isRemoteDispatchTerminal(record)) {
    // A re-made pairing stops the server reporting it here, so its last state proves nothing.
    return reporting ? 'working' : 'unverifiable'
  }
  if (record.worker_state === null) {
    return record.status === 'completed' ? 'completed' : 'failed'
  }
  return record.worker_state === 'succeeded'
    ? 'completed'
    : record.worker_state === 'failed'
      ? 'failed'
      : 'stopped'
}

function epochMs(timestamp: string): number | null {
  const parsed = Date.parse(exposeUtcTimestamp(timestamp) ?? timestamp)
  return Number.isFinite(parsed) ? parsed : null
}

function projectServerOwnedWorker(
  record: ServerOwnedWorkerRow,
  hostName: string | null
): BotWorkWorker {
  const state = workerState(record, record.link_state !== 'closed')
  const progress =
    record.status === 'dispatched' &&
    !record.task_settled_here &&
    !isRemoteDispatchTerminal(record) &&
    record.progress_note
      ? { note: record.progress_note, updatedAt: record.progress_updated_at }
      : null
  // A follow-up started there has no Task here; its spec is the server's.
  const display = buildOrchestrationTaskDisplayMetadata({
    spec: record.spec ?? '',
    taskTitle: record.task_title,
    displayName: record.display_name
  })
  return {
    dispatchId: record.dispatch_id,
    taskId: record.task_id,
    title: display.taskTitle || display.displayName || record.task_id,
    agent: record.agent,
    state,
    ...(progress
      ? {
          progressNote: progress.note,
          progressUpdatedAt: progress.updatedAt ? epochMs(progress.updatedAt) : null
        }
      : {}),
    stopped: record.worker_state === 'stopped' || record.worker_state === 'abandoned',
    // Its Dispatch failed there before any worker ran.
    startFailed: record.worker_state === null && record.status === 'failed',
    host: record.environment_id,
    hostName,
    // The server's workspace, as its start's answer or queue named it; read there, never here.
    worktreeId: record.worktree_id,
    startedAt: epochMs(record.created_at) ?? Date.now(),
    settledAt: state === 'working' || state === 'unverifiable' ? null : epochMs(record.updated_at)
  }
}

/** Batch-reads server-owned workers in one state-only query without selecting task or report
 *  payloads, each as its lineage's newest Dispatch, as a local worker is read. */
export async function readServerOwnedWorkers(
  runtime: ServerOwnedRuntime,
  dispatchIds: readonly string[]
): Promise<Map<string, BotWorkWorker | null>> {
  const unique = [...new Set(dispatchIds)]
  const out = new Map<string, BotWorkWorker | null>()
  if (unique.length === 0) {
    return out
  }
  const db = runtime.getOrchestrationDb()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SERVER_OWNED_WORKERS_SQL selects exact ServerOwnedWorkerRow columns.
  const rows = db.db
    .prepare(SERVER_OWNED_WORKERS_SQL)
    .all(JSON.stringify(unique)) as ServerOwnedWorkerRow[]
  const byId = new Map(rows.map((row) => [row.root, row]))
  const hostNames = new Map<string, Promise<string | null>>()
  for (const id of unique) {
    const row = byId.get(id)
    if (!row) {
      out.set(id, null)
      continue
    }
    const key = `${row.environment_id}\0${row.server_name ?? ''}`
    let hostName = hostNames.get(key)
    if (!hostName) {
      hostName = remoteServerName(runtime, row.environment_id, row.server_name)
      hostNames.set(key, hostName)
    }
    out.set(id, projectServerOwnedWorker(row, await hostName))
  }
  return out
}

/** The worker a server runs for this Orca's Dispatch, or null when no server runs it. */
export async function readServerOwnedWorker(
  runtime: ServerOwnedRuntime,
  dispatchId: string
): Promise<BotWorkWorker | null> {
  return (await readServerOwnedWorkers(runtime, [dispatchId])).get(dispatchId) ?? null
}
