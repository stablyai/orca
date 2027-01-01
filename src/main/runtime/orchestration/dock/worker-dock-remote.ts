// A chat's workers a paired server runs as its own (worker-start --on), from this Orca's record of them.
// They show like the chat's other workers, owned by that server: read-only here.
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  ABANDONED_HERE,
  isRemoteDispatchTerminal
} from '../db/remote-owned/remote-dispatch-records'
import { epoch } from './worker-dock-row-values'
import { buildOrchestrationTaskDisplayMetadata } from '#shared/orchestration/orchestration-task-display'
import {
  WORKER_DOCK_FAILURE_MS,
  WorkerDockEntry,
  type WorkerDockSnapshot
} from '#shared/orchestration/dock/worker-dock'

type RemoteDockRow = {
  dispatch_id: string
  environment_id: string
  task_id: string
  status: string
  worker_state: string | null
  last_failure: string | null
  agent: string | null
  dispatched_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
  progress_note: string | null
  progress_updated_at: string | null
  task_settled_here: number
  link_state: string | null
  spec: string | null
  task_title: string | null
  display_name: string | null
}

const REMOTE_DOCK_ROWS_SQL = `SELECT rd.dispatch_id, rd.environment_id, rd.task_id, rd.status,
  rd.worker_state, rd.last_failure, rd.agent, rd.dispatched_at, rd.completed_at,
  rd.created_at, rd.updated_at, rd.progress_note, rd.progress_updated_at, rd.task_settled_here,
  l.state AS link_state, t.spec, t.task_title, t.display_name
  FROM remote_dispatches rd INDEXED BY idx_remote_dispatches_creator_session
  LEFT JOIN tasks t ON t.id = rd.task_id
  LEFT JOIN remote_run_links l ON l.conversation_id = rd.conversation_id
  WHERE rd.creator_orca_session_id = ?
  ORDER BY rd.rowid DESC`

type RemoteDockState = WorkerDockEntry['state']

/** The dock state of a server-owned Dispatch; null for one that left the roster quietly, as a
 *  local success or a requested stop does. */
function remoteDockState(row: RemoteDockRow): RemoteDockState | null {
  const abandonedHere = row.task_settled_here === ABANDONED_HERE
  const terminal = isRemoteDispatchTerminal({ status: row.status, worker_state: row.worker_state })
  if (!terminal && !abandonedHere) {
    if (row.link_state === 'closed') {
      return 'unavailable'
    }
    return row.status === 'pending' || row.worker_state === 'starting' ? 'starting' : 'running'
  }
  if (abandonedHere) {
    return 'unexpected'
  }
  if (row.worker_state === 'succeeded') {
    return null
  }
  if (row.worker_state === null) {
    return row.status === 'completed' ? null : 'failed'
  }
  return row.worker_state === 'stopped' ? null : 'failed'
}

export type WorkerDockRemoteRead = {
  identities: WorkerDockSnapshot['identities']
  /** Detailed rows by dispatch id, for the window the read selects. */
  rows: Map<string, WorkerDockEntry>
  nextExpiry?: number
}

/** This chat's server-owned workers: open ones and recent failures on a current read, every open or
 *  failed one otherwise. */
export function readRemoteWorkerDock(
  db: OrchestrationDb,
  source: string,
  current: boolean,
  now: number
): WorkerDockRemoteRead {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: REMOTE_DOCK_ROWS_SQL selects exactly RemoteDockRow's columns.
  const records = db.db.prepare(REMOTE_DOCK_ROWS_SQL).all(source) as RemoteDockRow[]
  const identities: WorkerDockSnapshot['identities'] = []
  const rows = new Map<string, WorkerDockEntry>()
  let nextExpiry: number | undefined
  for (const record of records) {
    const state = remoteDockState(record)
    if (!state) {
      continue
    }
    const changedAt =
      epoch(record.completed_at) ?? epoch(record.updated_at) ?? epoch(record.created_at)
    const failed = state === 'failed' || state === 'unexpected'
    if (current && failed && changedAt !== null) {
      const expires = changedAt + WORKER_DOCK_FAILURE_MS
      if (expires <= now) {
        continue
      }
      nextExpiry = Math.min(nextExpiry ?? expires, expires)
    }
    const id = JSON.stringify([record.environment_id, source, 'worker', record.dispatch_id])
    identities.push({
      id,
      dispatchId: record.dispatch_id,
      state,
      changedAt,
      ownerActionsAvailable: false,
      settlement: null,
      hasModel: false
    })
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: record.spec ?? '',
      taskTitle: record.task_title,
      displayName: record.display_name
    })
    const active = state === 'starting' || state === 'running'
    rows.set(
      record.dispatch_id,
      WorkerDockEntry.parse({
        kind: 'worker',
        id,
        dispatchId: record.dispatch_id,
        source,
        name: record.display_name ?? record.agent ?? 'Worker',
        title: display.taskTitle || display.displayName || record.task_id,
        ...(record.agent ? { agent: record.agent } : {}),
        model: null,
        state,
        changedAt,
        startedAt: epoch(record.dispatched_at) ?? epoch(record.created_at),
        reason: failed
          ? (record.last_failure ??
            (record.task_settled_here === ABANDONED_HERE || record.worker_state === 'abandoned'
              ? 'abandoned'
              : null))
          : null,
        ...(active && typeof record.progress_note === 'string' && record.progress_note
          ? {
              progressNote: record.progress_note,
              progressUpdatedAt: epoch(record.progress_updated_at) ?? undefined
            }
          : {}),
        settlement: null,
        resultId: null,
        stoppable: false,
        ownerActionsAvailable: false
      })
    )
  }
  return { identities, rows, ...(nextExpiry === undefined ? {} : { nextExpiry }) }
}
