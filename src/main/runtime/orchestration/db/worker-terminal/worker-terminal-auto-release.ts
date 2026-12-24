import {
  liveWorkerTerminalAutoReleaseAt,
  type WorkerTerminalResourceRow,
  WORKER_RELEASABLE_STATES,
  WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../../../../shared/orchestration/workers/worker-auto-close'
import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationDb } from '../orchestration-db'
import { paneIdentityKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { WORKER_TERMINAL_RESOURCE_COLUMN_LIST } from '../row-column-lists'
import { exposeUtcTimestamp, toSqliteUtcTimestamp } from '../utc-timestamp'
import { findPaneResources } from './worker-terminal-pane-resources'

const RELEASABLE_STATES_SQL = WORKER_RELEASABLE_STATES.map((state) => `'${state}'`).join(', ')

// The owner Dispatch, local or a paired host's attachment, finished in a state Orca may close.
export const OWNER_RELEASABLE_SQL = `(
  EXISTS (
    SELECT 1 FROM worker_dispatches w
     WHERE w.dispatch_id = worker_terminal_resources.owner_dispatch_id
       AND w.state IN (${RELEASABLE_STATES_SQL})
  )
  OR EXISTS (
    SELECT 1 FROM remote_dispatch_attachments a
     WHERE a.dispatch_id = worker_terminal_resources.owner_dispatch_id
       AND a.state IN (${RELEASABLE_STATES_SQL})
  )
)`

// Armed for its owner and not yet kept, retained or released.
const ARMED_SQL = `auto_release_dispatch_id = owner_dispatch_id AND ownership_state = 'owned'
  AND release_state = 'not_requested'`

const SUSPENDED_CHAT_SQL = `${ARMED_SQL} AND auto_release_at IS NULL
  AND auto_release_dispatch_id IS NOT NULL
  AND terminal_handle GLOB '${STRUCTURED_WORKER_HANDLE_PREFIX}*'`

/** Arm once per owning Dispatch inside its settlement transaction; a repeat report never extends it. */
export function armWorkerTerminalAutoReleaseStatement(
  this: OrchestrationDb,
  dispatchId: string,
  nowMs = Date.now()
): void {
  const { changes } = this.db
    .prepare(
      `UPDATE worker_terminal_resources
          SET auto_release_at = ?, auto_release_dispatch_id = owner_dispatch_id,
              updated_at = datetime('now')
        WHERE owner_dispatch_id = ? AND ownership_state = 'owned'
          AND release_state = 'not_requested'
          AND auto_release_dispatch_id IS NOT owner_dispatch_id`
    )
    .run(toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS), dispatchId)
  if (changes > 0) {
    this.workerTerminalAutoReleaseListener?.()
  }
}

function queryArmedAutoReleasePaneIdentities(db: OrchestrationDb): Set<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT DISTINCT pane_key returns string rows when filtered IS NOT NULL.
  const rows = db.db
    .prepare(
      `SELECT DISTINCT pane_key FROM worker_terminal_resources
        WHERE ${ARMED_SQL} AND pane_key IS NOT NULL`
    )
    .all() as { pane_key: string }[]
  return new Set(rows.map((row) => paneIdentityKey(row.pane_key)))
}

function getArmedAutoReleasePaneIdentities(db: OrchestrationDb): Set<string> {
  // Never persist reads taken inside an uncommitted transaction; a rollback would leave the cache stale.
  if (db.db.isTransaction) {
    return queryArmedAutoReleasePaneIdentities(db)
  }
  if (db.armedAutoReleasePaneIdentities === null) {
    db.armedAutoReleasePaneIdentities = queryArmedAutoReleasePaneIdentities(db)
  }
  return db.armedAutoReleasePaneIdentities
}

/** Whether any settled worker terminal is currently armed for auto-release. */
export function hasAnyArmedWorkerTerminalAutoRelease(this: OrchestrationDb): boolean {
  return getArmedAutoReleasePaneIdentities(this).size > 0
}

/** Whether this pane currently has a settled worker terminal armed for auto-release. */
export function hasArmedWorkerTerminalAutoReleaseForPane(
  this: OrchestrationDb,
  paneKey: string
): boolean {
  const armed = getArmedAutoReleasePaneIdentities(this)
  return armed.size > 0 && armed.has(paneIdentityKey(paneKey))
}

function setArmedPaneCountdown(
  db: OrchestrationDb,
  paneKey: string,
  countdownSql: string,
  autoReleaseAt: string | null
): void {
  const matchSql = `${ARMED_SQL} AND ${countdownSql}`
  const update = db.db.prepare(
    `UPDATE worker_terminal_resources SET auto_release_at = ?, updated_at = datetime('now')
      WHERE id = ? AND ${matchSql}`
  )
  let changes = 0
  // Pick rows by armed state alone, so suspend and restart always resolve to the same rows.
  for (const resource of findPaneResources(db, paneKey, ARMED_SQL)) {
    changes += Number(update.run(autoReleaseAt, resource.id).changes)
  }
  if (changes > 0) {
    db.workerTerminalAutoReleaseListener?.()
  }
}

/** The agent works again: its countdown waits until it next rests. A claimed close is final. */
export function suspendWorkerTerminalAutoRelease(this: OrchestrationDb, paneKey: string): void {
  setArmedPaneCountdown(this, paneKey, 'auto_release_at IS NOT NULL', null)
}

/** The agent rests again: a suspended countdown starts over. */
export function restartWorkerTerminalAutoRelease(
  this: OrchestrationDb,
  paneKey: string,
  nowMs = Date.now()
): void {
  setArmedPaneCountdown(
    this,
    paneKey,
    'auto_release_at IS NULL',
    toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS)
  )
}

/** A closed chat reports no rest, so a suspended chat's agent is asked again every grace period. */
function recheckSuspendedChats(
  db: OrchestrationDb,
  nowMs: number,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
  const suspended = db.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE ${SUSPENDED_CHAT_SQL} AND updated_at <= ?`
    )
    .all(toSqliteUtcTimestamp(nowMs - WORKER_AUTO_CLOSE_GRACE_MS)) as WorkerTerminalResourceRow[]
  const update = db.db.prepare(
    `UPDATE worker_terminal_resources
        SET auto_release_at = CASE WHEN ${OWNER_RELEASABLE_SQL} THEN ? END, updated_at = ?
      WHERE id = ? AND ${SUSPENDED_CHAT_SQL}`
  )
  for (const resource of suspended) {
    const deadline = inTurn(resource)
      ? null
      : toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS)
    update.run(deadline, toSqliteUtcTimestamp(nowMs), resource.id)
  }
}

/** The automatic counterpart of a release request: it never overrides retention, keep or transfer.
 *  An agent in a turn when its deadline comes is suspended instead of claimed.
 *  The kept deadline marks the request automatic until an explicit request clears it. */
export function claimDueWorkerTerminalAutoReleases(
  this: OrchestrationDb,
  nowMs: number,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean = () => false
): number {
  if (this.workerAutoReleaseEnabled?.() === false) {
    return 0
  }
  recheckSuspendedChats(this, nowMs, inTurn)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
  const due = this.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL} AND auto_release_at <= ?
          AND ${OWNER_RELEASABLE_SQL}`
    )
    .all(toSqliteUtcTimestamp(nowMs)) as WorkerTerminalResourceRow[]
  let claimed = 0
  for (const resource of due) {
    if (inTurn(resource)) {
      if (resource.pane_key) {
        this.suspendWorkerTerminalAutoRelease(resource.pane_key)
      }
      continue
    }
    claimed += Number(
      this.db
        .prepare(
          `UPDATE worker_terminal_resources
            SET release_state = 'requested', retained_reason = NULL,
                release_requested_at = datetime('now'), release_error = NULL,
                updated_at = datetime('now')
          WHERE id = ? AND ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL} AND auto_release_at <= ?`
        )
        .run(resource.id, toSqliteUtcTimestamp(nowMs)).changes
    )
  }
  return claimed
}

/** A claimed close found its agent working again: back to suspended, output reference dropped. */
export function deferWorkerTerminalAutoRelease(this: OrchestrationDb, resourceId: string): void {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const resource = this.getWorkerTerminalResource(resourceId)
    const { changes } = this.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET release_state = 'not_requested', auto_release_at = NULL, archive_source = NULL,
                archive_status = NULL, release_requested_at = NULL, updated_at = datetime('now')
          WHERE id = ? AND ownership_state = 'owned' AND release_state IN ('requested', 'releasing')
            AND auto_release_at IS NOT NULL AND auto_release_dispatch_id = owner_dispatch_id`
      )
      .run(resourceId)
    if (changes > 0 && resource) {
      this.db
        .prepare('DELETE FROM worker_terminal_archives WHERE dispatch_id = ?')
        .run(resource.owner_dispatch_id)
    }
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
  this.workerTerminalAutoReleaseListener?.()
}

/** The automatic chat close's last word, run in the session lane right before Stop: clearing the
 *  deadline ends Keep open's chance to cancel it. A turn begun meanwhile calls it off; judged from the
 *  current row, so an explicit release that joined it passes. */
export function admitWorkerChatReleaseClose(
  this: OrchestrationDb,
  resourceId: string,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean,
  retryUnknown = false
): boolean {
  const current = this.getWorkerTerminalResource(resourceId)
  if (
    current?.auto_release_at &&
    current.auto_release_dispatch_id === current.owner_dispatch_id &&
    inTurn(current)
  ) {
    this.deferWorkerTerminalAutoRelease(resourceId)
    if (retryUnknown && current.pane_key) {
      const deferred = this.getWorkerTerminalResource(resourceId)
      if (
        deferred?.owner_dispatch_id === current.owner_dispatch_id &&
        deferred.terminal_handle === current.terminal_handle &&
        deferred.process_incarnation === current.process_incarnation &&
        deferred.pane_key === current.pane_key &&
        deferred.release_state === 'not_requested'
      ) {
        this.restartWorkerTerminalAutoRelease(current.pane_key)
      }
    }
    return false
  }
  const { changes } = this.db
    .prepare(
      `UPDATE worker_terminal_resources SET auto_release_at = NULL, updated_at = datetime('now')
        WHERE id = ? AND ownership_state = 'owned' AND release_state = 'releasing'`
    )
    .run(resourceId)
  return changes > 0
}

/** Reads only armed terminals, through their partial indexes, not every unreleased terminal. */
export const NEXT_WORKER_TERMINAL_AUTO_RELEASE_SQL = `SELECT MIN(at) AS at FROM (
  SELECT MIN(auto_release_at) AS at FROM worker_terminal_resources INDEXED BY idx_worker_terminal_resources_auto_release
   WHERE ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL}
  UNION ALL
  SELECT datetime(MIN(updated_at), '+${WORKER_AUTO_CLOSE_GRACE_MS / 1000} seconds')
    FROM worker_terminal_resources INDEXED BY idx_worker_terminal_resources_auto_release_suspended
   WHERE ${SUSPENDED_CHAT_SQL}
  UNION ALL
  SELECT MIN(home_auto_release_at) FROM federated_dispatches
   WHERE home_auto_release_state = 'armed' AND home_auto_release_at IS NOT NULL
)`

export function nextWorkerTerminalAutoReleaseAtMs(this: OrchestrationDb): number | null {
  // Off: nothing is due, so no timer runs until the setting turns back on.
  if (this.workerAutoReleaseEnabled?.() === false) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an aggregate SELECT always returns exactly this one-column row.
  const row = this.db.prepare(NEXT_WORKER_TERMINAL_AUTO_RELEASE_SQL).get() as { at: string | null }
  return row.at ? Date.parse(exposeUtcTimestamp(row.at) ?? row.at) : null
}

export function getLiveWorkerTerminalAutoReleaseAt(
  this: OrchestrationDb,
  dispatchId: string
): string | null {
  return liveWorkerTerminalAutoReleaseAt(this.getWorkerTerminalResourceByOwner(dispatchId))
}

export type WorkerTerminalAutoReleaseMethods = {
  getLiveWorkerTerminalAutoReleaseAt: typeof getLiveWorkerTerminalAutoReleaseAt
  hasAnyArmedWorkerTerminalAutoRelease: typeof hasAnyArmedWorkerTerminalAutoRelease
  hasArmedWorkerTerminalAutoReleaseForPane: typeof hasArmedWorkerTerminalAutoReleaseForPane
  armWorkerTerminalAutoReleaseStatement: typeof armWorkerTerminalAutoReleaseStatement
  suspendWorkerTerminalAutoRelease: typeof suspendWorkerTerminalAutoRelease
  restartWorkerTerminalAutoRelease: typeof restartWorkerTerminalAutoRelease
  deferWorkerTerminalAutoRelease: typeof deferWorkerTerminalAutoRelease
  claimDueWorkerTerminalAutoReleases: typeof claimDueWorkerTerminalAutoReleases
  admitWorkerChatReleaseClose: typeof admitWorkerChatReleaseClose
  nextWorkerTerminalAutoReleaseAtMs: typeof nextWorkerTerminalAutoReleaseAtMs
}

export function attachWorkerTerminalAutoRelease(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getLiveWorkerTerminalAutoReleaseAt,
    hasAnyArmedWorkerTerminalAutoRelease,
    hasArmedWorkerTerminalAutoReleaseForPane,
    armWorkerTerminalAutoReleaseStatement,
    suspendWorkerTerminalAutoRelease,
    restartWorkerTerminalAutoRelease,
    deferWorkerTerminalAutoRelease,
    claimDueWorkerTerminalAutoReleases,
    admitWorkerChatReleaseClose,
    nextWorkerTerminalAutoReleaseAtMs
  })
}
