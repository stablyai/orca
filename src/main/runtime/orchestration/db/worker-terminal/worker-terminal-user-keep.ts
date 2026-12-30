import { retentionSource, workerRetention } from './worker-retention'
import {
  isUserKeptWorkerTerminal,
  USER_KEPT_WORKER_TERMINAL_SQL,
  WORKER_SETTLED_STATES,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../orchestration-db'
import type { WorkerAutoCloseState } from '../../../../../shared/orchestration/workers/worker-auto-close'
import { exposeUtcTimestamp, toSqliteUtcTimestamp } from '../utc-timestamp'
import { OrchestrationError } from '../../orchestration-error'
import { retainTerminalResourceInTransaction } from './worker-terminal-retain'
import { OWNER_RELEASABLE_SQL } from './worker-terminal-auto-release'
import { findPaneResources } from './worker-terminal-pane-resources'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../../../../shared/orchestration/workers/worker-auto-close'

// Keep open wins at any stage up to its automatic close's admission; explicit releases pass.
const KEEPABLE_RESOURCE_SQL = `ownership_state = 'owned' AND (release_state = 'not_requested'
  OR (release_state IN ('requested', 'releasing') AND auto_release_at IS NOT NULL
      AND auto_release_dispatch_id = owner_dispatch_id))`

const KEPT_RESOURCE_SQL = `ownership_state = 'owned' AND ${USER_KEPT_WORKER_TERMINAL_SQL}`

/** Keep open: neither Orca nor the coordinator closes the worker until the user allows auto-close; follow-ups keep it kept. */
export function keepWorkerTerminalOpen(db: OrchestrationDb, paneKey: string): number {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    let changed = 0
    for (const candidate of findPaneResources(db, paneKey, KEEPABLE_RESOURCE_SQL)) {
      if (
        retainTerminalResourceInTransaction(
          db,
          candidate.id,
          candidate.owner_dispatch_id,
          KEEPABLE_RESOURCE_SQL,
          'user_kept'
        )
      ) {
        changed += 1
      }
    }
    db.db.exec('COMMIT')
    if (changed > 0) {
      db.workerTerminalAutoReleaseListener?.()
    }
    return changed
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}

/** Undoes Keep open; a finished worker gets a fresh countdown from `restAt`, held (null) while its agent works. */
export function allowWorkerTerminalAutoClose(
  db: OrchestrationDb,
  paneKey: string,
  restAt: (resource: WorkerTerminalResourceRow) => number | null
): number {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const update = db.db.prepare(
      `UPDATE worker_terminal_resources
          SET release_state = 'not_requested', retained_reason = NULL,
              auto_release_dispatch_id = CASE WHEN ${OWNER_RELEASABLE_SQL}
                THEN owner_dispatch_id ELSE auto_release_dispatch_id END,
              auto_release_at = CASE WHEN ${OWNER_RELEASABLE_SQL} THEN ? END,
              updated_at = datetime('now')
        WHERE id = ? AND ${KEPT_RESOURCE_SQL}`
    )
    let changed = 0
    for (const candidate of findPaneResources(db, paneKey, KEPT_RESOURCE_SQL)) {
      const resource = db.workerTerminals.getWorkerTerminalResource(candidate.id)
      const restMs = resource ? restAt(resource) : null
      const deadline =
        restMs === null ? null : toSqliteUtcTimestamp(restMs + WORKER_AUTO_CLOSE_GRACE_MS)
      changed += Number(update.run(deadline, candidate.id).changes)
    }
    db.db.exec('COMMIT')
    if (changed > 0) {
      db.workerTerminalAutoReleaseListener?.()
    }
    return changed
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}

/** Called before a stop changes anything: a refused stop must leave the worker and its authority as they were. */
export function refuseStopWhileKeptOpen(db: OrchestrationDb, dispatchId: string): void {
  if (isUserKeptWorkerTerminalOwner(db, dispatchId)) {
    throw keptOpenStopRefusal(dispatchId)
  }
}

export function isUserKeptWorkerTerminalOwner(db: OrchestrationDb, dispatchId: string): boolean {
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  return resource?.ownership_state === 'owned' && isUserKeptWorkerTerminal(resource)
}

export function keptOpenStopRefusal(dispatchId: string): OrchestrationError {
  return new OrchestrationError(
    'terminal_kept_open',
    `The user chose Keep open for Dispatch ${dispatchId}, so it was not stopped. Only the user can undo that, with Allow Auto-Close on its tab; then run worker-stop again.`
  )
}

export function keptOpenReleaseRefusal(dispatchId: string): string {
  return `The user chose Keep open for Dispatch ${dispatchId}, so it was not released. worker-release clears that only once Orca can confirm that the worker's process exited and its worktree was deleted.`
}

/** Undefined for a pane that is no worker's own; null for a worker nothing closes. */
export function getWorkerAutoCloseState(
  db: OrchestrationDb,
  paneKey: string,
  includeRetention = false
): WorkerAutoCloseState | null | undefined {
  const [candidate, other] = findPaneResources(
    db,
    paneKey,
    "ownership_state = 'owned' AND release_state != 'released'"
  )
  const resource = candidate
    ? db.workerTerminals.getWorkerTerminalResource(candidate.id)
    : undefined
  if (!resource) {
    return undefined
  }
  if (includeRetention && !other) {
    const source = retentionSource(resource)
    if (source && source !== 'user') {
      const id = resource.owner_dispatch_id
      const state =
        source === 'default' ? db.workerDispatches.getWorkerDispatch(id)?.state : undefined
      return { kept: true, retention: workerRetention(source, id, state) }
    }
  }
  if (db.workerAutoReleaseEnabled?.() === false) {
    return null
  }
  if (resource.release_state === 'retained') {
    return resource.retained_reason === 'user_kept' ? { kept: true } : null
  }
  const ownerState =
    db.workerDispatches.getWorkerDispatch(resource.owner_dispatch_id)?.state ??
    db.remoteAttachments.getRemoteDispatchAttachment(resource.owner_dispatch_id)?.state
  if (resource.release_state === 'not_requested' && ownerState) {
    if (!WORKER_SETTLED_STATES.includes(ownerState)) {
      return { kept: false, closesAt: null }
    }
    if (resource.auto_release_dispatch_id === resource.owner_dispatch_id) {
      return { kept: false, closesAt: exposeUtcTimestamp(resource.auto_release_at) }
    }
  }
  return closingAutomatically(resource)
    ? { kept: false, closesAt: exposeUtcTimestamp(resource.auto_release_at) }
    : null
}

function closingAutomatically(resource: WorkerTerminalResourceRow): boolean {
  return (
    (resource.release_state === 'requested' || resource.release_state === 'releasing') &&
    resource.auto_release_at !== null &&
    resource.auto_release_dispatch_id === resource.owner_dispatch_id
  )
}
