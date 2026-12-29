import {
  WORKER_RELEASABLE_STATES,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import type {
  KeepOpenSource,
  WorkerRetention
} from '#shared/orchestration/workers/worker-retention'

// The sweep index and older hosts use user_requested for both kinds of coordinator retention.
// Bind provenance to the resource and its retain revision, so an older writer invalidates it.
export const WORKER_RETENTION_SOURCE_SQL = `CASE WHEN release_state = 'retained' AND retained_reason = 'user_requested' THEN (
  SELECT json_extract(w.start_options, '$.retention.source')
    FROM worker_dispatches w JOIN worker_terminal_release_attempts a ON a.resource_id = worker_terminal_resources.id
   WHERE w.dispatch_id = worker_terminal_resources.origin_dispatch_id AND json_valid(w.start_options)
     AND json_extract(w.start_options, '$.retention.resource') = a.resource_id
     AND json_extract(w.start_options, '$.retention.attempt') = a.attempt
) END AS retention_source`

export function retentionSource(row: WorkerTerminalResourceRow): KeepOpenSource | undefined {
  if (row.ownership_state !== 'owned' || row.release_state !== 'retained') {
    return undefined
  }
  if (row.retained_reason === 'user_kept') {
    return 'user'
  }
  if (row.retained_reason !== 'user_requested') {
    return undefined
  }
  const source = 'retention_source' in row ? row.retention_source : null
  return source === 'default' || source === 'explicit' ? source : 'unknown'
}

export function workerRetention(
  source: KeepOpenSource | undefined,
  dispatchId: string,
  state: string | undefined
): WorkerRetention {
  if (!source) {
    return {}
  }
  return source === 'default' && WORKER_RELEASABLE_STATES.some((candidate) => candidate === state)
    ? {
        keepOpenSource: source,
        manualRelease: ['orchestration', 'worker-release', '--dispatch', dispatchId]
      }
    : { keepOpenSource: source }
}
