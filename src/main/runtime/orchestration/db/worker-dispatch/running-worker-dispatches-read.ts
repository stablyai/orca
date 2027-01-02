// Read on the orchestration reader thread, off the event loop.
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { exposeUtcTimestamp } from '../utc-timestamp'
import { readPendingStopReason } from './pending-stop-reason'

export type RunningWorkerDispatchForCutoff = {
  id: string
  agent: string | null
  orcaSessionId: string | null
  terminalHandle: string | null
  startedAt: number
  /** The cutoff already stopped it, but that stop was not proven. */
  stopUnproven: boolean
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null

function startOptionsAgent(startOptions: string | null): string | null {
  if (!startOptions) {
    return null
  }
  try {
    const parsed = asRecord(JSON.parse(startOptions))
    // A reused terminal names its agent only in the launch receipt.
    const agent = asRecord(asRecord(parsed?.launch)?.effective)?.agent ?? parsed?.agent
    return typeof agent === 'string' ? agent : null
  } catch {
    return null
  }
}

/** Local workers running or left by an unproven cutoff stop; other hosts keep their own workers' usage. */
export function readRunningWorkerDispatchesForUsageCutoff(
  connection: OrchestrationDbConnection
): RunningWorkerDispatchForCutoff[] {
  const rows: Record<string, unknown>[] = connection.db
    .prepare(
      `SELECT d.id, d.dispatched_at, d.assignee_orca_session_id, d.host_scope,
              w.start_options, w.agent_terminal_handle, w.state
         FROM dispatch_contexts d
         JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.status = 'dispatched' AND w.state IN ('ready', 'stop_unknown')
          AND w.worktree_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id)
        ORDER BY d.rowid`
    )
    .all()
  return rows.flatMap((row) => {
    const id = typeof row.id === 'string' ? row.id : null
    const dispatchedAt = typeof row.dispatched_at === 'string' ? row.dispatched_at : null
    // datetime('now') has no zone; read it as UTC, not local time.
    const startedAt = dispatchedAt
      ? Date.parse(exposeUtcTimestamp(dispatchedAt) ?? dispatchedAt)
      : Number.NaN
    if (!id || !Number.isFinite(startedAt)) {
      return []
    }
    const scope =
      typeof row.host_scope === 'string' ? readWorkerTerminalHostScope(row.host_scope) : null
    if (scope?.kind === 'remote' || scope?.kind === 'unreadable') {
      return []
    }
    const startOptions = typeof row.start_options === 'string' ? row.start_options : null
    const stopUnproven = row.state === 'stop_unknown'
    // A stop someone else began is theirs to retry.
    if (stopUnproven && (!startOptions || readPendingStopReason(startOptions) === null)) {
      return []
    }
    return [
      {
        id,
        agent: startOptionsAgent(startOptions),
        orcaSessionId:
          typeof row.assignee_orca_session_id === 'string' ? row.assignee_orca_session_id : null,
        terminalHandle:
          typeof row.agent_terminal_handle === 'string' ? row.agent_terminal_handle : null,
        startedAt,
        stopUnproven
      }
    ]
  })
}
