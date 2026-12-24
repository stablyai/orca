import {
  liveWorkerTerminalAutoReleaseAt,
  type WorkerTerminalResourceRow,
  WORKER_RELEASABLE_STATES,
  WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../../../../shared/orchestration/workers/worker-auto-close'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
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
  nowMs = Date.now(),
  resetRetry = false
): void {
  setArmedPaneCountdown(
    this,
    paneKey,
    resetRetry ? '1' : 'auto_release_at IS NULL',
    toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS)
  )
}

/** The automatic counterpart of a release request: it never overrides retention, keep or transfer.
 *  A busy chat may exit without another status event, so give it another deadline.
 *  The kept deadline marks the request automatic until an explicit request clears it. */
export function claimDueWorkerTerminalAutoReleases(
  this: OrchestrationDb,
  nowMs: number,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean = () => false
): number {
  if (this.workerAutoReleaseEnabled?.() === false) {
    return 0
  }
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
      if (isStructuredWorkerHandle(resource.terminal_handle)) {
        this.db
          .prepare(
            `UPDATE worker_terminal_resources SET auto_release_at = ?, updated_at = datetime('now')
              WHERE id = ? AND owner_dispatch_id = ? AND ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL}
                AND auto_release_at <= ?`
          )
          .run(
            toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS),
            resource.id,
            resource.owner_dispatch_id,
            toSqliteUtcTimestamp(nowMs)
          )
      } else if (resource.pane_key) {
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

/** A claimed close found its agent working again: drop its output reference and retry chats even if no rest is reported. */
export function deferWorkerTerminalAutoRelease(this: OrchestrationDb, resourceId: string): void {
  let rearm = false
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const resource = this.getWorkerTerminalResource(resourceId)
    const retryAt = isStructuredWorkerHandle(resource?.terminal_handle)
      ? toSqliteUtcTimestamp(Date.now() + WORKER_AUTO_CLOSE_GRACE_MS)
      : null
    const { changes } = this.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET release_state = 'not_requested', auto_release_at = ?, archive_source = NULL,
                archive_status = NULL, release_requested_at = NULL, updated_at = datetime('now')
          WHERE id = ? AND ownership_state = 'owned' AND release_state IN ('requested', 'releasing')
            AND auto_release_at IS NOT NULL AND auto_release_dispatch_id = owner_dispatch_id`
      )
      .run(retryAt, resourceId)
    if (changes > 0 && resource) {
      this.db
        .prepare('DELETE FROM worker_terminal_archives WHERE dispatch_id = ?')
        .run(resource.owner_dispatch_id)
    }
    this.db.exec('COMMIT')
    rearm = changes > 0 && retryAt !== null
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
  if (rearm) {
    this.workerTerminalAutoReleaseListener?.()
  }
}

/** The automatic chat close's last word, run in the session lane right before Stop: clearing the
 *  deadline ends Keep open's chance to cancel it. A turn begun meanwhile calls it off; judged from the
 *  current row, so an explicit release that joined it passes. */
export function admitWorkerChatReleaseClose(
  this: OrchestrationDb,
  resourceId: string,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean
): boolean {
  const current = this.getWorkerTerminalResource(resourceId)
  if (
    current?.auto_release_at &&
    current.auto_release_dispatch_id === current.owner_dispatch_id &&
    inTurn(current)
  ) {
    this.deferWorkerTerminalAutoRelease(resourceId)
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

/** Reads only terminals with a deadline, through their deadline index, not every unreleased terminal. */
export const NEXT_WORKER_TERMINAL_AUTO_RELEASE_SQL = `SELECT MIN(at) AS at FROM (
  SELECT MIN(auto_release_at) AS at FROM worker_terminal_resources INDEXED BY idx_worker_terminal_resources_auto_release
   WHERE ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL}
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
