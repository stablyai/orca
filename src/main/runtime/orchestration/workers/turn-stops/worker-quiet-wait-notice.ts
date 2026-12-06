import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  hasRelayedWorkerReport,
  readWorkerPresence,
  settleWorkerRestUnreported
} from '../../db/worker-presence/worker-presence-store'
import { lastCoordinatorReportAt } from '../../db/messages/last-coordinator-report'
import { restoredWords } from './stored-rest-words'
import { WORKER_RESTART_OFFERED_STAGE } from '../../db/worker-dispatch/worker-restart-resume'
import {
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStop,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

/** The earliest a wait is noticed after its turn ended: when the worker never reported, or reported
 *  long before. A policy, not a measurement: a missed wake costs the owner an unexplained silence, a
 *  needless one costs the coordinator a turn, and 15 minutes surfaces silence within one 30-minute
 *  cadence. */
export const QUIET_WAIT_NOTICE_AFTER_MS = 15 * 60_000
/** How long a report keeps the coordinator informed, and so the latest a wait is noticed after its
 *  turn ended. Also policy: a report delays the notice, never cancels it. */
export const QUIET_WAIT_REPORT_COVERS_MS = 30 * 60_000

/** When the notice of a wait from `since` is due: `lastReportAt` + 30 minutes, kept within 15 and 30
 *  minutes after `since`. Derived from the turn end and the mail alone, so a restart keeps it. */
export function quietWaitDue(since: number, lastReportAt: number | undefined): number {
  const earliest = since + QUIET_WAIT_NOTICE_AFTER_MS
  if (lastReportAt === undefined) {
    return earliest
  }
  return Math.min(
    Math.max(lastReportAt + QUIET_WAIT_REPORT_COVERS_MS, earliest),
    since + QUIET_WAIT_REPORT_COVERS_MS
  )
}

export type QuietWaitNotice = {
  from: string
  /** The held turn's end, which names the wait. */
  since: number
  commands: string[]
  paneKey: string
  chat?: true
  /** The held turn's own last words; never a later turn's. */
  lastOutput: string | undefined
  /** Orca restarted since the wait began and its chat shows no live wait (see `WorkerTurnStop`). */
  restartedWait?: 'idle' | 'unseen'
}

/** `sent`: in the coordinator's mail, now or before. `none`: never owed, for good: the Dispatch closed
 *  or is being stopped, or a later fact superseded the wait. `held`: not yet, while a check --wait,
 *  helpers, a pending question or an unaccepted start hold it. `failed`: not stored; may be retried.
 *  `{ due }`: a report keeps the coordinator informed until then. */
export type QuietWaitOutcome = 'sent' | 'none' | 'held' | 'failed' | { due: number }

// A paired worker that accepted its brief and nobody is stopping.
const RUNNING_REMOTE_STATES: ReadonlySet<string> = new Set(['ready', 'start_unknown'])

/** One notice per wait: the same id at every retry, restart or Run home. */
export function quietWaitNoticeId(dispatchId: string, since: number): string {
  return stopReportId(dispatchId, `quiet-wait:${since}`)
}

/** Decides the notice now. Never writes the worker's presence. */
export function sendQuietWaitNotice(
  db: OrchestrationDb,
  dispatchId: string,
  notice: QuietWaitNotice,
  deps: WorkerTurnStopReportDeps
): QuietWaitOutcome {
  // Any later fact of this worker (a turn, prompt, exit, a cut chat's report) supersedes the wait.
  if (!stillWaiting(db, dispatchId, notice.since)) {
    return 'none'
  }
  const target = admittedTarget(db, dispatchId)
  if (target === 'held' || target === 'none') {
    return target
  }
  const id = quietWaitNoticeId(dispatchId, notice.since)
  const already =
    target.kind === 'local'
      ? db.getMessageById(id) !== undefined
      : hasRelayedWorkerReport(db, dispatchId, id)
  if (already) {
    return 'sent'
  }
  // The holds first: they are cheap, and the report read may walk the Run's mail.
  if (
    deps.isWaitingForMail(`dispatch:${dispatchId}`) ||
    db.awaitsAnswerToLatestQuestion(dispatchId) ||
    // A paired worker's helpers are Dispatches here too, created by its Dispatch.
    db.hasOpenHelperDispatch(dispatchId)
  ) {
    return 'held'
  }
  const lastReportAt = readLastReport(db, target, notice.since)
  if (lastReportAt === 'failed') {
    return 'failed'
  }
  const due =
    lastReportAt === 'unknown'
      ? notice.since + QUIET_WAIT_REPORT_COVERS_MS
      : quietWaitDue(notice.since, lastReportAt)
  if (Date.now() < due) {
    return { due }
  }
  const stop: WorkerTurnStop = {
    from: notice.from,
    reason: 'background-wait',
    lastOutput: notice.lastOutput,
    backgroundWait: {
      since: notice.since,
      commands: notice.commands,
      paneKey: notice.paneKey,
      ...(notice.chat ? { chat: true as const } : {})
    },
    ...(lastReportAt !== undefined ? { lastReportAt } : {}),
    ...(notice.restartedWait ? { restartedWait: notice.restartedWait } : {})
  }
  return sendWorkerReport(db, target, stop, id, deps) ? 'sent' : 'failed'
}

/** When the worker last reported. A read that fails is tried again until the latest due; from then
 *  the notice goes out saying the time is unknown, never that it sent none. This bounds the report
 *  read only: a hold that still stands, or a send that fails, can keep the notice later. */
function readLastReport(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  since: number
): number | undefined | 'unknown' | 'failed' {
  try {
    return lastCoordinatorReportAt(db, target, since)
  } catch (error) {
    console.warn("[orchestration] reading a worker's last report failed", error)
    return Date.now() < since + QUIET_WAIT_REPORT_COVERS_MS ? 'failed' : 'unknown'
  }
}

/** The wait still stands and its Dispatch is open: a notice held for now may still be owed. */
export function noticeStillOwed(db: OrchestrationDb, dispatchId: string, since: number): boolean {
  return stillWaiting(db, dispatchId, since) && admittedTarget(db, dispatchId) !== 'none'
}

export function stillWaiting(db: OrchestrationDb, dispatchId: string, since: number): boolean {
  const fence = readWorkerPresence(db, dispatchId)?.fence
  // A chat whose tasks ended with its fallback wake saved still waits from the same turn end.
  return fence === `background:${since}` || fence === `background-fallback:${since}`
}

/** A restart's wait whose notice is decided: its stored rest, kept until now as the notice's owner,
 *  is settled, unless a later fact already replaced it. */
export function settleRestoredWait(db: OrchestrationDb, dispatchId: string, since: number): void {
  if (stillWaiting(db, dispatchId, since)) {
    settleWorkerRestUnreported(db, dispatchId)
  }
}

/** An open Dispatch its worker accepted and nobody asked to stop, or a paired server's live attachment. */
function admittedTarget(
  db: OrchestrationDb,
  dispatchId: string
): WorkerTurnStopDispatch | 'held' | 'none' {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (dispatch) {
    if (
      (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
      db.isWorkerStopRequested(dispatchId)
    ) {
      return 'none'
    }
    const worker = db.getWorkerDispatch(dispatchId)
    // Offered for a restart: the person who resumes it or not decides, as for an offered chat.
    if (worker?.stage === WORKER_RESTART_OFFERED_STAGE) {
      return 'none'
    }
    return worker?.state === 'starting' ? 'held' : { kind: 'local', dispatch }
  }
  const attachment = db.getRemoteDispatchAttachment(dispatchId)
  if (attachment?.state === 'starting') {
    return 'held'
  }
  return attachment && RUNNING_REMOTE_STATES.has(attachment.state)
    ? { kind: 'remote', attachment }
    : 'none'
}

// The fields of a recorded rest a restart's notice reads; an unexpected `lastOutput` is no words.
const StoredRest = lazyZodSchema(() =>
  z.object({
    from: z.string(),
    lastOutput: z.unknown().optional(),
    quietWaitWords: z.unknown().optional()
  })
)

/** The worker and last words a recorded wait's rest was stored with. */
export function storedRest(
  db: OrchestrationDb,
  dispatchId: string
): { from: string; lastOutput: string | undefined } | null {
  const report = readWorkerPresence(db, dispatchId)?.report
  let stored: unknown
  try {
    stored = report ? JSON.parse(report) : null
  } catch {
    return null
  }
  const parsed = StoredRest.safeParse(stored)
  if (!parsed.success) {
    return null
  }
  const { from, lastOutput, quietWaitWords } = parsed.data
  return { from, lastOutput: restoredWords(lastOutput, quietWaitWords) }
}
