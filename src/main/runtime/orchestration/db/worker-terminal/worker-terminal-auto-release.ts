import {
  liveWorkerTerminalAutoReleaseAt,
  type WorkerTerminalResourceRow,
  WORKER_RELEASABLE_STATES,
  WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../../../../shared/orchestration/workers/worker-auto-close'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeUtcTimestamp, toSqliteUtcTimestamp } from '../utc-timestamp'

const RELEASABLE_STATES_SQL = WORKER_RELEASABLE_STATES.map((state) => `'${state}'`).join(', ')

/** Hard bound on post-settlement deferral: once an armed countdown has been suspended for this
 *  long in total, working again no longer yields the close. Without it, a turn that rests only
 *  briefly between retries restarts the grace countdown forever and a settled worker is never
 *  released (#58308). */
export const WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS = 5 * 60_000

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
  // A fresh arm (a new settlement, possibly after redispatched work) starts deferral over.
  const armedIds = resourceIds(
    this,
    'SELECT id FROM worker_terminal_resources WHERE owner_dispatch_id = ?',
    dispatchId
  )
  const { changes } = this.db
    .prepare(
      `UPDATE worker_terminal_resources SET auto_release_at = ?, auto_release_dispatch_id = owner_dispatch_id, updated_at = datetime('now') WHERE owner_dispatch_id = ? AND ownership_state = 'owned' AND release_state = 'not_requested' AND auto_release_dispatch_id IS NOT owner_dispatch_id`
    )
    .run(toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS), dispatchId)
  if (changes > 0) {
    for (const id of armedIds) {
      this.autoReleaseSuspendedAtMs.delete(id)
    }
    this.workerTerminalAutoReleaseListener?.()
  }
}

function resourceIds(db: OrchestrationDb, sql: string, param: string): string[] {
  const ids: string[] = []
  for (const row of db.db.prepare(sql).iterate(param)) {
    if (typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string') {
      ids.push(row.id)
    }
  }
  return ids
}

function queryArmedAutoReleasePaneKeys(db: OrchestrationDb): Set<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT DISTINCT pane_key returns string rows when filtered IS NOT NULL.
  const rows = db.db
    .prepare(
      `SELECT DISTINCT pane_key FROM worker_terminal_resources
        WHERE ${ARMED_SQL} AND pane_key IS NOT NULL`
    )
    .all() as { pane_key: string }[]
  return new Set(rows.map((row) => row.pane_key))
}

function getArmedAutoReleasePaneKeys(db: OrchestrationDb): Set<string> {
  // Never persist reads taken inside an uncommitted transaction; a rollback would leave the cache stale.
  if (db.db.isTransaction) {
    return queryArmedAutoReleasePaneKeys(db)
  }
  if (db.armedAutoReleasePaneKeys === null) {
    db.armedAutoReleasePaneKeys = queryArmedAutoReleasePaneKeys(db)
  }
  return db.armedAutoReleasePaneKeys
}

/** Whether any settled worker terminal is currently armed for auto-release. */
export function hasAnyArmedWorkerTerminalAutoRelease(this: OrchestrationDb): boolean {
  return getArmedAutoReleasePaneKeys(this).size > 0
}

/** Whether this pane currently has a settled worker terminal armed for auto-release. */
export function hasArmedWorkerTerminalAutoReleaseForPane(
  this: OrchestrationDb,
  paneKey: string
): boolean {
  return getArmedAutoReleasePaneKeys(this).has(paneKey)
}

/** The agent works again: its countdown waits until it next rests. A claimed close is final. */
export function suspendWorkerTerminalAutoRelease(
  this: OrchestrationDb,
  paneKey: string,
  nowMs = Date.now()
): void {
  // Remember when this countdown was first suspended; rests may restart the grace
  // deadline, but they must not erase how long settlement has already been deferred.
  const suspendedIds = resourceIds(
    this,
    `SELECT id FROM worker_terminal_resources WHERE pane_key = ? AND ${ARMED_SQL} AND auto_release_at IS NOT NULL`,
    paneKey
  )
  const { changes } = this.db
    .prepare(
      `UPDATE worker_terminal_resources SET auto_release_at = NULL, updated_at = datetime('now')
        WHERE pane_key = ? AND ${ARMED_SQL} AND auto_release_at IS NOT NULL`
    )
    .run(paneKey)
  if (changes > 0) {
    for (const id of suspendedIds) {
      if (!this.autoReleaseSuspendedAtMs.has(id)) {
        this.autoReleaseSuspendedAtMs.set(id, nowMs)
      }
    }
    this.workerTerminalAutoReleaseListener?.()
  }
}

/** Whether this resource's post-settlement deferral has used up the hard bound. */
export function autoReleaseDeferralExpired(
  this: OrchestrationDb,
  resourceId: string,
  nowMs = Date.now()
): boolean {
  const suspendedAt = this.autoReleaseSuspendedAtMs.get(resourceId)
  return suspendedAt !== undefined && nowMs - suspendedAt >= WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
}

/** The agent rests again: a suspended countdown starts over. */
export function restartWorkerTerminalAutoRelease(
  this: OrchestrationDb,
  paneKey: string,
  nowMs = Date.now()
): void {
  const { changes } = this.db
    .prepare(
      `UPDATE worker_terminal_resources SET auto_release_at = ?, updated_at = datetime('now')
        WHERE pane_key = ? AND ${ARMED_SQL} AND auto_release_at IS NULL`
    )
    .run(toSqliteUtcTimestamp(nowMs + WORKER_AUTO_CLOSE_GRACE_MS), paneKey)
  if (changes > 0) {
    this.workerTerminalAutoReleaseListener?.()
  }
}

/** The automatic counterpart of a release request: it never overrides retention, keep or transfer.
 *  An agent in a turn when its deadline comes is suspended instead of claimed, unless its
 *  post-settlement deferral has already used up the hard bound.
 *  The kept deadline marks the request automatic until an explicit request clears it. */
export function claimDueWorkerTerminalAutoReleases(
  this: OrchestrationDb,
  nowMs: number,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean = () => false
): number {
  if (this.workerAutoReleaseEnabled?.() === false) {
    return 0
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table yields its row type.
  const due = this.db
    .prepare(
      `SELECT * FROM worker_terminal_resources WHERE ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL} AND auto_release_at <= ? AND ${OWNER_RELEASABLE_SQL}`
    )
    .all(toSqliteUtcTimestamp(nowMs)) as WorkerTerminalResourceRow[]
  let claimed = 0
  for (const resource of due) {
    if (inTurn(resource) && !this.autoReleaseDeferralExpired(resource.id, nowMs)) {
      if (resource.pane_key) {
        this.suspendWorkerTerminalAutoRelease(resource.pane_key, nowMs)
      }
      continue
    }
    const changes = Number(
      this.db
        .prepare(
          `UPDATE worker_terminal_resources SET release_state = 'requested', retained_reason = NULL, release_requested_at = datetime('now'), release_error = NULL, updated_at = datetime('now') WHERE id = ? AND ${WORKER_TERMINAL_AUTO_RELEASE_LIVE_SQL} AND auto_release_at <= ?`
        )
        .run(resource.id, toSqliteUtcTimestamp(nowMs)).changes
    )
    // Keep the deferral anchor through claim and release recovery: the
    // working-yield checks at close time still need it (see #58454 review).
    // It is cleared on a fresh arm and when the release completes.
    claimed += changes
  }
  // Even a suspended or newly restarted countdown must respect its deferral bound.
  // Set a due deadline so Keep open and the close path still recognize an automatic request.
  if (this.autoReleaseSuspendedAtMs.size > 0) {
    const claimExpired = this.db.prepare(
      `UPDATE worker_terminal_resources SET release_state = 'requested', retained_reason = NULL, auto_release_at = ?, release_requested_at = datetime('now'), release_error = NULL, updated_at = datetime('now') WHERE id = ? AND ${ARMED_SQL} AND ${OWNER_RELEASABLE_SQL}`
    )
    for (const [resourceId, suspendedAt] of this.autoReleaseSuspendedAtMs) {
      if (nowMs - suspendedAt >= WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS) {
        claimed += Number(claimExpired.run(toSqliteUtcTimestamp(nowMs), resourceId).changes)
      }
    }
  }
  return claimed
}

/** A claimed close found its agent working again: back to suspended, output reference dropped.
 *  A close-time deferral starts the deferral bound too, so repeated yields cannot evade it. */
export function deferWorkerTerminalAutoRelease(
  this: OrchestrationDb,
  resourceId: string,
  nowMs = Date.now()
): void {
  if (!this.autoReleaseSuspendedAtMs.has(resourceId)) {
    this.autoReleaseSuspendedAtMs.set(resourceId, nowMs)
  }
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const resource = this.getWorkerTerminalResource(resourceId)
    const { changes } = this.db
      .prepare(
        `UPDATE worker_terminal_resources SET release_state = 'not_requested', auto_release_at = NULL, archive_source = NULL, archive_status = NULL, release_requested_at = NULL, updated_at = datetime('now') WHERE id = ? AND ownership_state = 'owned' AND release_state IN ('requested', 'releasing') AND auto_release_at IS NOT NULL AND auto_release_dispatch_id = owner_dispatch_id`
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
}

/** The automatic chat close's last word, run in the session lane right before Stop: clearing the
 *  deadline ends Keep open's chance to cancel it. A turn begun meanwhile calls it off; judged from the
 *  current row, so an explicit release that joined it passes. */
export function admitWorkerChatReleaseClose(
  this: OrchestrationDb,
  resourceId: string,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean,
  retryUnknown = false,
  nowMs = Date.now()
): boolean {
  const current = this.getWorkerTerminalResource(resourceId)
  if (
    current?.auto_release_at &&
    current.auto_release_dispatch_id === current.owner_dispatch_id &&
    inTurn(current) &&
    !this.autoReleaseDeferralExpired(resourceId, nowMs)
  ) {
    this.deferWorkerTerminalAutoRelease(resourceId, nowMs)
    if (retryUnknown && current.pane_key) {
      const deferred = this.getWorkerTerminalResource(resourceId)
      if (
        deferred?.owner_dispatch_id === current.owner_dispatch_id &&
        deferred.terminal_handle === current.terminal_handle &&
        deferred.process_incarnation === current.process_incarnation &&
        deferred.pane_key === current.pane_key &&
        deferred.release_state === 'not_requested'
      ) {
        this.restartWorkerTerminalAutoRelease(current.pane_key, nowMs)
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
  const deadline = row.at ? Date.parse(exposeUtcTimestamp(row.at) ?? row.at) : null
  if (this.autoReleaseSuspendedAtMs.size === 0) {
    return deadline
  }
  // The bound can expire before a restarted quiet deadline, not just while suspended.
  const eligibleForDeferralDeadline = this.db.prepare(
    `SELECT 1 FROM worker_terminal_resources WHERE id = ? AND ${ARMED_SQL} AND ${OWNER_RELEASABLE_SQL}`
  )
  let next = deadline
  for (const [resourceId, suspendedAt] of this.autoReleaseSuspendedAtMs) {
    const expiry = suspendedAt + WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
    if ((next === null || expiry < next) && eligibleForDeferralDeadline.get(resourceId)) {
      next = expiry
    }
  }
  return next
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
  autoReleaseDeferralExpired: typeof autoReleaseDeferralExpired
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
    autoReleaseDeferralExpired,
    restartWorkerTerminalAutoRelease,
    deferWorkerTerminalAutoRelease,
    claimDueWorkerTerminalAutoReleases,
    admitWorkerChatReleaseClose,
    nextWorkerTerminalAutoReleaseAtMs
  })
}
