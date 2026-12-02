// A worker a paired server runs as its own (worker-start --on): known here only by this Orca's
// record of it, as worker-show reads it, never by a call there.
import { buildOrchestrationTaskDisplayMetadata } from '../../shared/orchestration/orchestration-task-display'
import type { OrchestrationSessionWorkerState } from '../../shared/orchestration-session-workers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { remoteDispatchProgress } from '../runtime/orchestration/db/remote-owned/remote-dispatch-progress'
import { getRemoteRunLink } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { remoteServerName } from '../runtime/orchestration/federation/remote-owned/remote-owned-reads'
import type { BotWorkWorker } from './bot-work-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { cleanBotWorkText } from './bot-work-turn-note'

type ServerOwnedRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
>

function workerState(
  record: RemoteDispatchRow,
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

/** Server-owned rows show the last report received here. The same batch stays offline. */
export function projectServerOwnedQuietTools(
  db: OrchestrationDb,
  workers: ReadonlyMap<string, BotWorkWorker>
): void {
  if (workers.size === 0) {
    return
  }
  const reports = db.db
    .prepare(
      `WITH latest AS (
         SELECT r.dispatch_id, r.progress_updated_at, m.id AS message_id,
           row_number() OVER (PARTITION BY r.dispatch_id ORDER BY m.sequence DESC) AS position
         FROM json_each(?) AS ids
         JOIN remote_dispatches r ON r.dispatch_id = ids.value
         JOIN message_dispatch_provenance p ON p.dispatch_id = r.dispatch_id
         JOIN messages m ON m.id = p.message_id AND m.run_id = r.run_id
         WHERE m.type = 'escalation' AND r.status = 'dispatched' AND r.task_settled_here = 0
           AND unixepoch(m.created_at) >= unixepoch(r.updated_at)
       )
       SELECT dispatch_id, progress_updated_at, json_extract(payload, '$.modelWaitSince') AS since,
         json_extract(payload, '$.modelWaitReportedAt') AS reported_at,
         json_extract(payload, '$.toolName') AS tool_name
       FROM latest JOIN messages ON messages.id = latest.message_id
       WHERE position = 1 AND CASE WHEN json_valid(payload)
         THEN json_extract(payload, '$.modelWait') = 'tool-quiet' ELSE false END`
    )
    .all(JSON.stringify([...workers.keys()]))
  for (const {
    dispatch_id: id,
    since,
    tool_name: name,
    reported_at,
    progress_updated_at
  } of reports) {
    const worker = typeof id === 'string' ? workers.get(id) : undefined
    const progressAt = typeof progress_updated_at === 'string' ? epochMs(progress_updated_at) : null
    if (
      worker &&
      typeof since === 'number' &&
      since >= 0 &&
      since <= 8.64e15 &&
      typeof reported_at === 'number' &&
      (progressAt === null || progressAt <= reported_at)
    ) {
      const toolName = typeof name === 'string' ? cleanBotWorkText(name) : ''
      worker.modelWait = {
        since,
        kind: 'tool-quiet',
        lastReported: true,
        ...(toolName ? { toolName } : {})
      }
    }
  }
}

/** The worker a server runs for this Orca's Dispatch, or null when no server runs it. */
export async function readServerOwnedWorker(
  runtime: ServerOwnedRuntime,
  dispatchId: string
): Promise<BotWorkWorker | null> {
  const db = runtime.getOrchestrationDb()
  const record = getRemoteDispatch(db, dispatchId)
  const task = record && db.getTask(record.task_id)
  if (!record || !task) {
    return null
  }
  const link = getRemoteRunLink(db, record.conversation_id)
  const state = workerState(record, link?.state !== 'closed')
  const progress = remoteDispatchProgress(record)
  const display = buildOrchestrationTaskDisplayMetadata({
    spec: task.spec,
    taskTitle: task.task_title,
    displayName: task.display_name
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
    hostName: await remoteServerName(runtime, record.environment_id, link?.server_name),
    // The workspace is the server's; this Orca's record doesn't name it.
    worktreeId: null,
    startedAt: epochMs(record.created_at) ?? Date.now(),
    settledAt: state === 'working' || state === 'unverifiable' ? null : epochMs(record.updated_at)
  }
}
