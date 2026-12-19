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
> & {
  root_id: string
  spec: string | null
  task_title: string | null
  display_name: string | null
  link_state: string | null
  server_name: string | null
}

const SERVER_OWNED_WORKERS_SQL = `WITH RECURSIVE chain(root_id, dispatch_id, conversation_id, depth, visited) AS (
    SELECT r0.dispatch_id, r0.dispatch_id, r0.conversation_id, 0, ',' || r0.dispatch_id || ','
    FROM json_each(?) j
    JOIN remote_dispatches r0 ON r0.dispatch_id = j.value
    UNION ALL
    SELECT c.root_id, f.dispatch_id, c.conversation_id, c.depth + 1, c.visited || f.dispatch_id || ','
    FROM chain c
    JOIN remote_dispatches f
      ON f.follow_up_of_dispatch_id = c.dispatch_id
     AND f.conversation_id = c.conversation_id
    WHERE INSTR(c.visited, ',' || f.dispatch_id || ',') = 0
  ),
  latest AS (
    SELECT root_id, dispatch_id
    FROM (
      SELECT root_id, dispatch_id,
        ROW_NUMBER() OVER (PARTITION BY root_id ORDER BY depth DESC, dispatch_id DESC) AS rn
      FROM chain
    )
    WHERE rn = 1
  )
  SELECT latest.root_id, r.dispatch_id, r.environment_id, r.task_id, r.status,
    r.worker_state, r.agent, r.task_settled_here, r.progress_note, r.progress_updated_at,
    r.created_at, r.updated_at,
    COALESCE(t.spec, rt.spec) AS spec,
    COALESCE(t.task_title, rt.task_title) AS task_title,
    COALESCE(t.display_name, rt.display_name) AS display_name,
    l.state AS link_state, l.server_name
  FROM latest
  JOIN remote_dispatches r ON r.dispatch_id = latest.dispatch_id
  LEFT JOIN remote_dispatches root_rd ON root_rd.dispatch_id = latest.root_id
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN tasks rt ON rt.id = root_rd.task_id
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
    // The workspace is the server's; this Orca's record doesn't name it.
    worktreeId: null,
    startedAt: epochMs(record.created_at) ?? Date.now(),
    settledAt: state === 'working' || state === 'unverifiable' ? null : epochMs(record.updated_at)
  }
}

/** Batch-reads server-owned workers in one state-only query without selecting task or report payloads. */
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
  const byId = new Map(rows.map((row) => [row.root_id, row]))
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
