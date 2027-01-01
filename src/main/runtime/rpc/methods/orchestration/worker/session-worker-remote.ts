// A paired server's own workers (worker-start --on) in a chat's sessionWorkers: read from this Orca's
// record of them, never a call there, as worker-show reads one.
import {
  ORCHESTRATION_SESSION_WORKERS_LIMIT,
  workerResultSummary,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import { buildOrchestrationTaskDisplayMetadata } from '#shared/orchestration/orchestration-task-display'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import {
  remoteWorkerIsTerminal,
  type RemoteWorkerSessionRow
} from '../../../../orchestration/db/remote-owned/remote-worker-session-reads'

function epochMs(timestamp: string | null): number | null {
  const parsed = timestamp ? Date.parse(exposeUtcTimestamp(timestamp) ?? timestamp) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

/** The server-owned Dispatches a chat created, as `sessionWorkers` shows them: newest first, capped
 *  as a local chat's workers are. */
export function projectRemoteSessionWorkers(
  rows: readonly RemoteWorkerSessionRow[]
): OrchestrationSessionWorker[] {
  return rows.slice(0, ORCHESTRATION_SESSION_WORKERS_LIMIT).map((row) => {
    const terminal = remoteWorkerIsTerminal(row)
    const abandonedHere = row.task_settled_here === 2
    const reporting = row.link_state !== 'closed'
    const state: OrchestrationSessionWorker['state'] = !terminal
      ? abandonedHere
        ? 'stopped'
        : reporting
          ? 'working'
          : 'unverifiable'
      : row.worker_state === null
        ? row.status === 'completed'
          ? 'completed'
          : 'failed'
        : row.worker_state === 'succeeded'
          ? 'completed'
          : row.worker_state === 'failed'
            ? 'failed'
            : 'stopped'
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: row.spec ?? '',
      taskTitle: row.task_title,
      displayName: row.display_name
    })
    const progress =
      state === 'working' && !abandonedHere && row.progress_note
        ? { note: row.progress_note, updatedAt: row.progress_updated_at }
        : null
    return {
      dispatchId: row.dispatch_id,
      taskId: row.task_id,
      runId: row.run_id,
      title: display.taskTitle || display.displayName || row.task_id,
      agent: row.agent,
      state,
      ...(row.last_report ? { summary: workerResultSummary(row.last_report) } : {}),
      liveness: terminal ? ('exited' as const) : ('unverifiable' as const),
      host: 'remote' as const,
      hostEnvironmentId: row.environment_id,
      worktreeId: row.worktree_id ?? null,
      paneKey: null,
      chatSessionId: null,
      startedAt: epochMs(row.dispatched_at ?? row.created_at) ?? Date.now(),
      settledAt: terminal ? (epochMs(row.completed_at ?? row.updated_at) ?? null) : null,
      ...(progress
        ? {
            progressNote: progress.note,
            progressUpdatedAt: epochMs(progress.updatedAt)
          }
        : {})
    }
  })
}

/** A chat's server-owned workers, as `sessionWorkers` shows them; connector-only reads keep the ones a
 *  connector turn woke. */
export function readRemoteSessionWorkers(
  rows: readonly RemoteWorkerSessionRow[]
): OrchestrationSessionWorker[] {
  return projectRemoteSessionWorkers(rows)
}
