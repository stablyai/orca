// A terminal worker whose terminal a daemon loss or reboot took, resumed once in its own conversation.

import { isResumableTuiAgent } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  readWorkerResumeSession,
  type WorkerResumeSession
} from '../dispatch-context/worker-follow-up-lineage'
import { readWorkerPresence, type WorkerPresence } from '../worker-presence/worker-presence-store'
import type { OrchestrationDb } from '../orchestration-db'
import { isSessionArchiveDispatchFenced } from '../session-archive/session-archive-records'
import { takeMailHandedToCutTurn } from './restart-cut-mail'
import { noteQuestionEdge } from '../messages/question-edges'
import { workerTerminalProcessBootId } from '../../terminal-authority/release/worker-terminal-boot-exit-proof'

/** Marks a Dispatch whose worker was resumed after a restart; a second loss is not resumed again. */
export const WORKER_RESTART_RESUMED_STAGE = 'restart_resumed'
/** A lost worker whose resume waits on a person, as a cut chat does with Resume work on restart off. */
export const WORKER_RESTART_OFFERED_STAGE = 'restart_offered'

/** A worker its coordinator moved to another account after a usage limit; a later restart still resumes it. */
export const WORKER_ACCOUNT_SWITCHED_STAGE = 'account_switched'

// No release begun: a kept-open worker (as every remote-owned one is) resumes like any other.
const RESUMABLE_RELEASE_STATES: readonly string[] = ['not_requested', 'retained']
const RESUMABLE_RELEASE_SQL = "('not_requested', 'retained')"
// Retained because the release could not prove the terminal's identity: a release began.
const UNPROVEN_RETAINED = 'identity_unproven'

export type WorkerRestartStage =
  | typeof WORKER_RESTART_RESUMED_STAGE
  | typeof WORKER_RESTART_OFFERED_STAGE
  | typeof WORKER_ACCOUNT_SWITCHED_STAGE

export type WorkerRestartResumeClaim = {
  dispatchId: string
  worktreeId: string
  session: WorkerResumeSession
  /** What the worker was doing when its terminal went: only `working` is asked to continue. */
  presence: Exclude<WorkerPresence, 'gone'> | null
}

/**
 * Claims an open Dispatch's one restart resume. Refuses a Dispatch already resumed once, one its
 * coordinator stopped or released, one still starting or already gone, and a conversation this
 * host cannot resume. The claim is durable before any agent starts, so a crash mid-resume never loops.
 */
export function claimWorkerRestartResume(
  db: OrchestrationDb,
  dispatchId: string,
  stage: WorkerRestartStage = WORKER_RESTART_RESUMED_STAGE
): WorkerRestartResumeClaim | null {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const claim = readClaimable(db, dispatchId)
    if (claim) {
      // Claimed again at the same stage, it keeps the time it was first offered.
      db.db
        .prepare(
          `UPDATE worker_dispatches SET stage = ?, updated_at = datetime('now')
            WHERE dispatch_id = ? AND state = 'ready' AND stage IS NOT ?`
        )
        .run(stage, dispatchId, stage)
    }
    db.db.exec('COMMIT')
    return claim
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}

/** The claim a lost worker's restart takes, logged; a failed read leaves today's outcome. */
export function claimLostWorkerRestart(
  db: OrchestrationDb | null,
  dispatchId: string,
  stage: WorkerRestartStage
): WorkerRestartResumeClaim | null {
  try {
    const claim = db ? claimWorkerRestartResume(db, dispatchId, stage) : null
    if (claim) {
      console.info('[orchestration] holding a terminal worker for its restart resume', {
        dispatchId,
        presence: claim.presence,
        stage
      })
    }
    return claim
  } catch (error) {
    console.warn('[orchestration] claiming a worker restart resume failed', dispatchId, error)
    return null
  }
}

/** Reads an open Dispatch's claim for an in-place pane replacement without writing a restart stage. */
export function readReplacedWorkerRestartClaim(
  db: OrchestrationDb | null,
  dispatchId: string
): WorkerRestartResumeClaim | null {
  try {
    return db ? readClaimable(db, dispatchId, { replacedInPlace: true }) : null
  } catch (error) {
    console.warn('[orchestration] reading a worker replacement claim failed', dispatchId, error)
    return null
  }
}

function readClaimable(
  db: OrchestrationDb,
  dispatchId: string,
  options: { replacedInPlace?: boolean } = {}
): WorkerRestartResumeClaim | null {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const session = readWorkerResumeSession(resource)
  const presence = readWorkerPresence(db, dispatchId)?.presence ?? null
  if (
    !dispatch ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    worker?.state !== 'ready' ||
    (!options.replacedInPlace && worker.stage === WORKER_RESTART_RESUMED_STAGE) ||
    !resource?.worktree_id ||
    // A pane replaced in place comes back whoever opened it, `worker-start --terminal` included.
    (resource.ownership_state !== 'owned' &&
      !(options.replacedInPlace && resource.ownership_state === 'external')) ||
    !RESUMABLE_RELEASE_STATES.includes(resource.release_state) ||
    resource.retained_reason === UNPROVEN_RETAINED ||
    !session ||
    !isResumableTuiAgent(session.agent) ||
    // A transcript is readable only on the host that recorded it.
    session.captureHostId !== LOCAL_EXECUTION_HOST_ID ||
    presence === 'gone' ||
    // Moved or resumed elsewhere: the copy here must not come back too.
    isSessionArchiveDispatchFenced(db, dispatchId)
  ) {
    return null
  }
  return { dispatchId, worktreeId: resource.worktree_id, session, presence }
}

/** The restart stage of an open Dispatch still waiting on, or resumed after, a restart. */
export function openWorkerRestartStage(db: OrchestrationDb, dispatchId: string): string | null {
  return isWorkerRestartResumeOpen(db, dispatchId)
    ? (db.workerDispatches.getWorkerDispatch(dispatchId)?.stage ?? null)
    : null
}

/** An offered resume no person has taken or dismissed yet. */
export function isWorkerRestartOffered(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.workerDispatches.getWorkerDispatch(dispatchId)?.stage === WORKER_RESTART_OFFERED_STAGE &&
    isWorkerRestartResumeOpen(db, dispatchId)
  )
}

export type WorkerRestartOffer = WorkerRestartResumeClaim & {
  /** The task's own name, else its spec: what the person sees the worker as. */
  taskName: string
  offeredAt: number
}

/** Every open Dispatch whose lost worker waits on a person's Resume or dismissal, in one read. */
export function listWorkerRestartOffers(db: OrchestrationDb): WorkerRestartOffer[] {
  return db.db
    .prepare(
      `SELECT w.dispatch_id AS dispatch_id, w.updated_at AS updated_at,
              COALESCE(NULLIF(t.display_name, ''), NULLIF(t.task_title, ''), t.spec) AS name,
              r.worktree_id AS worktree_id, r.resume_session AS resume_session,
              p.presence AS presence
         FROM worker_dispatches w
         CROSS JOIN dispatch_contexts c ON c.id = w.dispatch_id
         CROSS JOIN tasks t ON t.id = c.task_id
         CROSS JOIN worker_terminal_resources r ON r.owner_dispatch_id = w.dispatch_id
         LEFT JOIN worker_presence p ON p.dispatch_id = w.dispatch_id
        -- The IN list names idx_worker_dispatches_recoverable, so only live workers are read.
        WHERE w.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
          AND w.state = 'ready' AND w.stage = ?
          AND c.status IN ('pending', 'dispatched')
          AND r.ownership_state = 'owned' AND r.release_state IN ${RESUMABLE_RELEASE_SQL}
          AND COALESCE(r.retained_reason, '') != '${UNPROVEN_RETAINED}'
          AND (p.presence IS NULL OR p.presence != 'gone')`
    )
    .all(WORKER_RESTART_OFFERED_STAGE)
    .flatMap((row) => {
      const session = readWorkerResumeSession({
        resume_session: typeof row.resume_session === 'string' ? row.resume_session : null
      })
      const presence =
        row.presence === 'working' || row.presence === 'resting' || row.presence === 'prompt'
          ? row.presence
          : null
      return typeof row.dispatch_id === 'string' && typeof row.worktree_id === 'string' && session
        ? [
            {
              dispatchId: row.dispatch_id,
              worktreeId: row.worktree_id,
              session,
              presence,
              taskName: typeof row.name === 'string' ? row.name : '',
              offeredAt: Date.parse(`${String(row.updated_at)}Z`) || Date.now()
            }
          ]
        : []
    })
}

/** A claimed resume may still start: its coordinator has not stopped or released the Dispatch since. */
export function isWorkerRestartResumeOpen(db: OrchestrationDb, dispatchId: string): boolean {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  return (
    (dispatch?.status === 'pending' || dispatch?.status === 'dispatched') &&
    db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'ready' &&
    (resource?.ownership_state === 'owned' || resource?.ownership_state === 'external') &&
    RESUMABLE_RELEASE_STATES.includes(resource.release_state) &&
    resource.retained_reason !== UNPROVEN_RETAINED
  )
}

/** Points the Dispatch, its worker and its terminal resource at the terminal its agent resumed in. */
export function rebindRestartedWorkerTerminal(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    handle: string
    paneKey: string
    processIncarnation: string
    hostScope?: string | null
  }
): boolean {
  let from: string | null
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const dispatch = db.dispatches.getDispatchContextById(params.dispatchId)
    const worker = db.workerDispatches.getWorkerDispatch(params.dispatchId)
    if (
      !dispatch ||
      (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
      worker?.state !== 'ready'
    ) {
      db.db.exec('COMMIT')
      return false
    }
    from = dispatch.assignee_handle
    db.db
      .prepare(
        `UPDATE dispatch_contexts
            SET assignee_handle = ?, assignee_pane_key = ?, process_incarnation = ?,
                host_scope = COALESCE(?, host_scope), consumer_generation = consumer_generation + 1
          WHERE id = ?`
      )
      .run(
        params.handle,
        params.paneKey,
        params.processIncarnation,
        params.hostScope ?? null,
        params.dispatchId
      )
    db.db
      .prepare(
        `UPDATE worker_dispatches SET agent_terminal_handle = ?, updated_at = datetime('now')
          WHERE dispatch_id = ?`
      )
      .run(params.handle, params.dispatchId)
    const hostScope =
      params.hostScope ??
      db.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)?.host_scope
    const resource = db.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET terminal_handle = ?, pane_key = ?, process_incarnation = ?, process_boot_id = ?,
                endpoint_incarnation = ?, host_scope = COALESCE(?, host_scope),
                updated_at = datetime('now')
          WHERE owner_dispatch_id = ? AND ownership_state IN ('owned', 'external')
            AND release_state IN ${RESUMABLE_RELEASE_SQL}
            AND COALESCE(retained_reason, '') != '${UNPROVEN_RETAINED}'`
      )
      .run(
        params.handle,
        params.paneKey,
        params.processIncarnation,
        workerTerminalProcessBootId(hostScope, params.processIncarnation),
        params.processIncarnation,
        params.hostScope ?? null,
        params.dispatchId
      )
    // A release that began meanwhile owns the terminal: the Dispatch keeps its lost one.
    if (Number(resource.changes) === 0) {
      db.db.exec('ROLLBACK')
      return false
    }
    // Mail the cut turn was handed is in the conversation that resumes; anything else the lost
    // terminal never acknowledged is delivered again to the resumed one.
    takeMailHandedToCutTurn(db, `dispatch:${params.dispatchId}`, params.handle)
    db.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(`dispatch:${params.dispatchId}`)
    db.db.exec('COMMIT')
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
  if (from) {
    noteQuestionEdge({ kind: 'rebound', from, to: params.handle })
  }
  // Committed: open islands that count this worker from another chat look at its new pane. Outside
  // the transaction's error path, and a listener's error never undoes the committed rebind.
  try {
    db.crewChanges.notify(new Set(['assignments']))
  } catch {
    // The next change or read shows the new pane.
  }
  return true
}
