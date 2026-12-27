import type { OrchestrationDb } from '../../db/orchestration-db'
import { hasOutboundCoordinatorReport } from '../../db/messages/dispatch-outbound-coordinator-report'
import { readCoordinatorMailCount } from '../../db/messages/dispatch-read-mail'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { confirmUnknownWorkerStart, observeWorkerWorking } from './worker-working-observation'
import { POTENTIALLY_LIVE_REMOTE_ATTACHMENT_STATES } from '../../db/federation/remote-attachment-liveness'
import {
  hasRelayedWorkerReport,
  nextWorkerPresence,
  readWorkerPresence,
  writeWorkerPresence,
  type WorkerPresenceRow
} from '../../db/worker-presence/worker-presence-store'
import {
  clearPersistentWorkerIdle,
  isAcceptedPauseRest,
  isDeclaredIdleRest,
  recordPersistentWorkerPause
} from '../../db/worker-presence/persistent-worker-store'
import {
  approvalReportId,
  isDeliberateRest,
  isFailedLeadTurnFence,
  presenceReportId,
  sendWorkerReport,
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerRestFact,
  type WorkerTurnStop,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { awaitsAPerson, isWorkerGone, isWorkerStartRest } from './worker-turn-stop-wording'
import { startOutcomeReportIdFor } from './start-outcome-report'
import { parseRest, storedReport, type StoredRest } from './worker-rest-record'

const LIVE_ATTACHMENT_STATES: readonly string[] = POTENTIALLY_LIVE_REMOTE_ATTACHMENT_STATES

export type WorkerRest = Pick<WorkerTurnStop, WorkerRestFact> & {
  reason: Exclude<WorkerTurnStop['reason'], WorkerGone['reason']>
}

export type WorkerGone = Pick<
  WorkerTurnStop,
  'from' | 'lastOutput' | 'cause' | 'warning' | 'leftover' | 'neverStarted' | 'restartsOnMail'
> & { reason: 'exited' | 'lost' | 'never-ready' | 'start-failed' }

/** What an edge saw of its worker. `fence` names the rest: its process or chat turn and when it began,
 *  so the same rest seen twice is one fact and a new rest is another, even in the same presence. */
export type WorkerObservation =
  | {
      presence: 'working'
      /** A turn that began after the worker stopped, though nothing recorded the stop: a new fact. */
      newTurn?: true
    }
  | {
      presence: 'at-rest'
      fence: string
      rest: WorkerRest
      /** The key builds before the presence table gave this rest; its report must not go out twice. */
      legacyStopKey: string
      /** The whole id, for a report those builds did not key by a stop. */
      legacyReportId?: string
      /** A rest the coordinator already knows of: recorded with nothing to report. */
      unreported?: true | ((current: WorkerPresenceRow | null) => boolean)
    }
  | {
      presence: 'gone'
      /** The process or provider that ended. A worker is gone once until it works again. */
      fence: string
      gone: WorkerGone
      legacyStopKey: string
      keepUsageLimitDeadline?: boolean
      /** Settles the Dispatch in the same transaction as recording its pending report. */
      settle?: () => WorkerTurnStop['settled']
    }

/** Edges only observe; whether and how the coordinator hears of it is decided below.
 *  Callers have checked the observation is current. True when a report of this rest is in mail. */
export function observeWorker(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  observation: WorkerObservation,
  deps: WorkerTurnStopReportDeps
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const current = readWorkerPresence(db, dispatchId)
  if (observation.presence === 'working') {
    observeWorkerWorking(db, target, observation.newTurn === true)
    return false
  }
  if (observation.presence === 'gone') {
    // A worker whose Dispatch settled is gone for good, whichever edge sees it go next; one left open
    // (a chat that mail restarts) ends only the provider its fence names.
    const alreadyGone = current?.presence === 'gone' && !isDispatchOpen(db, target)
    const woken: Parameters<WorkerTurnStopReportDeps['notify']>[] = []
    const pendingOrSent = runLifecycleWriteTransaction(db.db, 'observe_worker_gone', () => {
      const row = nextWorkerPresence(current, {
        presence: 'gone',
        fence: alreadyGone ? current.fence : observation.fence,
        report: storedReport({ ...observation.gone, settled: observation.settle?.() }, observation)
      })
      if (observation.settle) {
        // A mailbox write can roll back its entire transaction. Commit the end and its pending report first.
        if (row.changed) {
          writeWorkerPresence(db, dispatchId, row)
        }
        return { ...row, changed: false }
      }
      const stored = reconcileWorkerReport(db, target, row, {
        ...deps,
        notify: (...mail) => woken.push(mail)
      })
      if (observation.keepUsageLimitDeadline && !stored) {
        throw new Error('The chat exit report could not replace its usage-limit deadline')
      }
      return stored
    })
    woken.forEach((mail) => deps.notify(...mail))
    return typeof pendingOrSent === 'boolean'
      ? pendingOrSent
      : reconcileWorkerReport(db, target, pendingOrSent, deps)
  }
  const { rest, unreported } = observation
  const quiet = typeof unreported === 'function' ? unreported(current) : unreported
  // A rest proves its turn ran, though a missed hook may have hidden the turn's start.
  if (target.kind === 'local' && !isWorkerStartRest(rest.reason)) {
    confirmUnknownWorkerStart(db, dispatchId)
  }
  // A restart or rebind can see an accepted pause again under a new fence: it is the same rest.
  if (
    rest.reason === 'finished' &&
    isAcceptedPauseRest(db, dispatchId, observation.legacyStopKey)
  ) {
    return false
  }
  const next = nextWorkerPresence(current, {
    presence: awaitsAPerson(rest.reason) ? 'prompt' : 'resting',
    fence: observation.fence,
    report: quiet ? null : storedReport(rest, observation)
  })
  // A quiet rest is never decided, so a new one uses up a pause declaration here.
  if (quiet && next.changed && rest.reason !== 'background-wait') {
    clearPersistentWorkerIdle(db, dispatchId)
  }
  // Seen again, an undecided rest is decided again: what held it back may have cleared.
  const sent = reconcileWorkerReport(db, target, next, deps)
  // One report per approval: an approval already reported under another rest is in mail too.
  return (
    sent ||
    (rest.approval !== undefined &&
      target.kind === 'local' &&
      db.getMessageById(approvalReportId(dispatchId, rest.approval.approvalId)) !== undefined)
  )
}

/** What held a rest back may have cleared without the worker moving (a wait for mail that ended, or
 *  a restart that dropped every wait), or its report's mail failed: its stored rest is decided
 *  again. True when it went out now. */
export function reconsiderWorkerRest(
  db: OrchestrationDb,
  dispatchId: string,
  deps: WorkerTurnStopReportDeps
): boolean {
  const row = readWorkerPresence(db, dispatchId)
  // A gone report names how its Dispatch settled, so it is still owed once the Dispatch closed.
  const target = row?.report ? currentWorkerTarget(db, dispatchId, row.presence === 'gone') : null
  return row && target ? reconcileWorkerReport(db, target, { ...row, changed: false }, deps) : false
}

/** A worker's wait for mail that ended empty no longer holds back its rest. */
export function reconsiderRestAfterWait(mailbox: string, deps: WorkerTurnStopReportDeps): void {
  const db = deps.getDb()
  if (!db || !mailbox.startsWith('dispatch:')) {
    return
  }
  try {
    reconsiderWorkerRest(db, mailbox.slice('dispatch:'.length), deps)
  } catch (error) {
    console.warn('[orchestration] reconsidering a worker rest failed', mailbox, error)
  }
}

/** A helper that settled no longer holds back its creator's clean finish, once none is left open. */
export function reconsiderCreatorRest(mailbox: string, deps: WorkerTurnStopReportDeps): void {
  const db = deps.getDb()
  if (!db || !mailbox.startsWith('dispatch:')) {
    return
  }
  try {
    const helper = db.getDispatchContextById(mailbox.slice('dispatch:'.length))
    const creator = helper?.creator_dispatch_id
    if (
      creator &&
      helper.status !== 'pending' &&
      helper.status !== 'dispatched' &&
      !db.hasOpenHelperDispatch(creator)
    ) {
      reconsiderWorkerRest(db, creator, deps)
    }
  } catch (error) {
    console.warn('[orchestration] reconsidering a creator rest failed', mailbox, error)
  }
}

/** The open Dispatch, or the active attachment of a paired server's worker, whose worker this is. */
function currentWorkerTarget(
  db: OrchestrationDb,
  dispatchId: string,
  settledToo: boolean
): WorkerTurnStopDispatch | null {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (dispatch) {
    return settledToo || dispatch.status === 'pending' || dispatch.status === 'dispatched'
      ? { kind: 'local', dispatch }
      : null
  }
  const attachment = db.getRemoteDispatchAttachment(dispatchId)
  return attachment && LIVE_ATTACHMENT_STATES.includes(attachment.state)
    ? { kind: 'remote', attachment }
    : null
}

/** A remote attachment settles at its Run home; this side sees only active ones. */
function isDispatchOpen(db: OrchestrationDb, target: WorkerTurnStopDispatch): boolean {
  const status = target.kind === 'local' && db.getDispatchContextById(target.dispatch.id)?.status
  return target.kind === 'remote' || status === 'pending' || status === 'dispatched'
}

/** Decides, words and sends the report of the worker's current rest, once. Writes the row once: with the
 *  report's mail when it goes out, else as decided or still undecided. True when it went out now. */
function reconcileWorkerReport(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  row: WorkerPresenceRow & { changed: boolean },
  deps: WorkerTurnStopReportDeps
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const keep = () => (row.changed && writeWorkerPresence(db, dispatchId, row), false)
  const decided = (mailCount: number | undefined): WorkerPresenceRow => ({
    ...row,
    report: null,
    reportedGeneration: row.generation,
    reportedMailCount: mailCount ?? row.reportedMailCount
  })
  const reportedGeneration = row.reportedGeneration ?? 0
  if (!row.report || row.presence === 'working' || reportedGeneration >= row.generation) {
    return keep()
  }
  const rest = parseRest(row.report)
  if (!rest) {
    writeWorkerPresence(db, dispatchId, decided(undefined))
    return false
  }
  if (!isWorkerGone(rest.reason) && db.isWorkerStopRequested(dispatchId)) {
    return keep()
  }
  // A declared pause is no news. Mail counts are left alone, so a later undeclared finish still is.
  // Only a newly seen rest: one held from earlier predates any declaration made since.
  if (row.changed && rest.reason === 'finished' && isDeclaredIdleRest(db, dispatchId, rest)) {
    // Decided without its pause record, this rest would never be tried again.
    runLifecycleWriteTransaction(db.db, 'accept_worker_pause', () => {
      writeWorkerPresence(db, dispatchId, decided(undefined))
      recordPersistentWorkerPause(db, dispatchId, row.generation, rest.legacyStopKey)
      clearPersistentWorkerIdle(db, dispatchId)
    })
    // The pane already reads done, so an open dock needs telling that the rest is a pause.
    db.workerDockSources.changedDispatch(dispatchId)
    db.crewChanges.notify()
    return false
  }
  // Any other decided rest uses up the declaration, so no later turn can inherit it.
  if (row.changed && rest.reason !== 'background-wait') {
    clearPersistentWorkerIdle(db, dispatchId)
  }
  const finishedMail =
    rest.reason === 'finished'
      ? (rest.mailTaken ?? readCoordinatorMailCount(db, dispatchId))
      : undefined
  if (!isWorkerGone(rest.reason) && isDeliberateRest(db, target, rest, deps)) {
    const transientlyHeld =
      deps.isWaitingForMail(`dispatch:${dispatchId}`) ||
      db.awaitsAnswerToLatestQuestion(dispatchId) ||
      (target.kind === 'local' && db.hasOpenHelperDispatch(dispatchId))
    if (
      rest.reason === 'finished' &&
      !transientlyHeld &&
      hasOutboundCoordinatorReport(db, target, rest)
    ) {
      writeWorkerPresence(db, dispatchId, decided(finishedMail))
      return false
    }
    return keep()
  }
  if (
    (finishedMail !== undefined &&
      row.reportedMailCount !== null &&
      finishedMail <= row.reportedMailCount) ||
    reportedByEarlierBuild(db, target, rest, row, finishedMail)
  ) {
    writeWorkerPresence(db, dispatchId, decided(finishedMail))
    return false
  }
  // A background wait is one fact however often a prompt interrupts it.
  const id =
    'approval' in rest && rest.approval
      ? approvalReportId(dispatchId, rest.approval.approvalId)
      : 'backgroundWait' in rest && rest.backgroundWait
        ? stopReportId(dispatchId, `background:${rest.backgroundWait.since}`)
        : isFailedLeadTurnFence(row.fence)
          ? stopReportId(dispatchId, row.fence)
          : (startOutcomeReportIdFor(db, target, rest) ??
            presenceReportId(dispatchId, row.generation))
  const sent = sendWorkerReport(db, target, rest, id, deps, () =>
    writeWorkerPresence(db, dispatchId, decided(finishedMail))
  )
  return sent || keep()
}

/** A build before the presence table may already have told the coordinator of this rest, by its own key.
 *  Looked up only until this Dispatch's first report here: after that the row knows. */
function reportedByEarlierBuild(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  rest: StoredRest,
  row: { reportedGeneration: number | null; reportedMailCount: number | null },
  finishedMail: number | undefined
): boolean {
  const legacyKey =
    finishedMail !== undefined
      ? row.reportedMailCount === null && `finished:${finishedMail}`
      : !('approval' in rest && rest.approval) &&
        row.reportedGeneration === null &&
        rest.legacyStopKey
  if (!legacyKey) {
    return false
  }
  const dispatchId = workerTurnStopDispatchId(target)
  const id =
    finishedMail === undefined && rest.legacyReportId
      ? rest.legacyReportId
      : stopReportId(dispatchId, legacyKey)
  return target.kind === 'local'
    ? db.getMessageById(id) !== undefined
    : hasRelayedWorkerReport(db, dispatchId, id)
}
