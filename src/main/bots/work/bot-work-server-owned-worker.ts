// A worker a paired server runs as its own (worker-start --on): known here only by this Orca's
// record of it, as worker-show reads it, never by a call there.
import { buildOrchestrationTaskDisplayMetadata } from '#shared/orchestration/orchestration-task-display'
import type { OrchestrationSessionWorkerState } from '#shared/orchestration-session-workers'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import {
  ABANDONED_HERE,
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { exposeUtcTimestamp } from '../../runtime/orchestration/db/utc-timestamp'
import { remoteServerName } from '../../runtime/orchestration/federation/remote-owned/remote-owned-reads'
import type { ServerOwnedWorkerRow } from './bot-work-server-owned-worker-rows'
import type { BotWorkWorker } from './bot-work-types'

type ServerOwnedRuntime = {
  parts: {
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
    >
  }
}

function workerState(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state' | 'task_settled_here'>,
  reporting: boolean
): OrchestrationSessionWorkerState {
  if (!isRemoteDispatchTerminal(record)) {
    if (record.task_settled_here === ABANDONED_HERE) {
      return 'stopped'
    }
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

export function projectServerOwnedWorker(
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
    stopped: state === 'stopped',
    // The linked Dispatch failed there before any worker ran; a follow-up that failed so is no failed start.
    startFailed:
      record.root_id === record.dispatch_id &&
      record.worker_state === null &&
      record.status === 'failed',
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
  dispatchIds: readonly string[],
  signal?: AbortSignal
): Promise<Map<string, BotWorkWorker | null>> {
  const unique = [...new Set(dispatchIds)]
  const out = new Map<string, BotWorkWorker | null>()
  if (unique.length === 0) {
    return out
  }
  signal?.throwIfAborted()
  const rows = await orchestrationReader().read(
    runtime.parts.orchestration.getOrchestrationDb(),
    'serverOwnedWorkerRows',
    { dispatchIds: unique },
    signal
  )
  signal?.throwIfAborted()
  const byId = new Map(rows.map((row) => [row.root_id, row]))
  const hostNames = new Map<string, Promise<string | null>>()
  for (const id of unique) {
    signal?.throwIfAborted()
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
