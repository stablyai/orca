import type { OrchestrationDb } from '../db/orchestration-db'
import {
  WorkerDockEntry,
  WORKER_DOCK_FAILURE_MS,
  type WorkerDockSnapshot
} from '../../../../shared/orchestration/dock/worker-dock'
import { isRemoteDispatchTerminal } from '../db/remote-owned/remote-dispatch-records'
import { epoch } from './worker-dock-row-values'

type ServerOwnedDockRow = {
  dispatch_id: string
  status: string
  worker_state: string | null
  last_failure: string | null
  agent: string | null
  progress_note: string | null
  progress_updated_at: string | null
  task_settled_here: number
  stop_owed: number
  created_at: string
  updated_at: string
  link_state: string | null
  home: string | null
  title: string
  display_name: string | null
}

const SERVER_OWNED_DOCK_ROWS_SQL = `SELECT rd.dispatch_id, rd.status, rd.worker_state,
  rd.last_failure, rd.agent, rd.progress_note, rd.progress_updated_at, rd.task_settled_here,
  rd.stop_owed, rd.created_at, rd.updated_at, rl.state AS link_state,
  (SELECT id FROM worker_dock_authority LIMIT 1) AS home,
  COALESCE(t.task_title, t.spec, rd.task_id) AS title, t.display_name
  FROM remote_dispatches rd
  LEFT JOIN tasks t ON t.id = rd.task_id
  LEFT JOIN remote_run_links rl ON rl.conversation_id = rd.conversation_id
  WHERE rd.creator_orca_session_id = ?
  ORDER BY rd.rowid DESC`

/** Adds a chat's paired-server Dispatches to its local dock roster, with the nearest expiry. */
export function mergeServerOwnedDock(
  db: OrchestrationDb,
  source: string,
  current: boolean,
  now: number,
  identities: WorkerDockSnapshot['identities'],
  nextExpiry: number | undefined
): { entries: Map<string, WorkerDockEntry>; nextExpiry: number | undefined } {
  const entries = new Map<string, WorkerDockEntry>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly the ServerOwnedDockRow columns.
  const records = db.db.prepare(SERVER_OWNED_DOCK_ROWS_SQL).all(source) as ServerOwnedDockRow[]
  for (const record of records) {
    const entry = projectServerOwnedDockEntry(record, source)
    if (!entry) {
      continue
    }
    if (current) {
      if (entry.state === 'saving' || entry.state === 'idle') {
        continue
      }
      if (entry.state === 'failed' || entry.state === 'unexpected') {
        const expires = (entry.changedAt ?? 0) + WORKER_DOCK_FAILURE_MS
        if (expires <= now) {
          continue
        }
        nextExpiry = Math.min(nextExpiry ?? expires, expires)
      }
    }
    entries.set(entry.id, entry)
    identities.push({
      kind: entry.kind,
      id: entry.id,
      dispatchId: entry.dispatchId,
      state: entry.state,
      changedAt: entry.changedAt,
      ownerActionsAvailable: entry.ownerActionsAvailable,
      settlement: entry.settlement,
      hasModel: false
    })
  }
  return { entries, nextExpiry }
}

function projectServerOwnedDockEntry(
  record: ServerOwnedDockRow,
  source: string
): WorkerDockEntry | null {
  const terminal = isRemoteDispatchTerminal({
    status: record.status,
    worker_state: record.worker_state
  })
  let state: WorkerDockEntry['state']
  let settlement: string | null = null
  if (record.task_settled_here === 2) {
    state = 'unexpected'
    settlement = `remote:${record.updated_at}`
  } else if (!terminal) {
    if (record.link_state === 'closed') {
      state = 'unavailable'
    } else if (record.stop_owed === 1) {
      state = 'stopping'
    } else if (
      record.worker_state === 'starting' ||
      (record.worker_state === null && record.status === 'pending')
    ) {
      state = 'starting'
    } else if (record.worker_state === 'stopping') {
      state = 'stopping'
    } else {
      state = 'running'
    }
  } else if (record.worker_state === 'stopped') {
    return null
  } else if (record.worker_state === null) {
    state = record.status === 'completed' ? 'saving' : 'failed'
  } else if (record.worker_state === 'succeeded') {
    state = 'saving'
  } else if (record.worker_state === 'failed') {
    state = 'failed'
  } else if (record.worker_state === 'abandoned') {
    state = 'unexpected'
  } else {
    state = 'failed'
  }
  if (state === 'failed' || state === 'unexpected') {
    settlement = `remote:${record.updated_at}`
  }
  const changedAt = epoch(record.updated_at) ?? epoch(record.created_at)
  const progress =
    record.status === 'dispatched' && !record.task_settled_here && !terminal && record.progress_note
      ? { note: record.progress_note, updatedAt: record.progress_updated_at }
      : null
  const identity = JSON.stringify([record.home, source, 'worker', record.dispatch_id])
  return WorkerDockEntry.parse({
    kind: 'worker',
    id: identity,
    dispatchId: record.dispatch_id,
    source,
    name: record.display_name ?? record.agent ?? 'Worker',
    title: record.title,
    ...(record.agent ? { agent: record.agent } : {}),
    model: null,
    state,
    changedAt,
    startedAt: epoch(record.created_at),
    reason: record.last_failure ?? null,
    ...(progress
      ? {
          progressNote: progress.note,
          progressUpdatedAt: epoch(progress.updatedAt) ?? undefined
        }
      : {}),
    settlement,
    resultId: null,
    stoppable: false,
    ownerActionsAvailable: false
  })
}
