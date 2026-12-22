import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'
import { isPotentiallyLiveRemoteAttachment } from '../../db/federation/remote-attachment-liveness'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import {
  observeWorker,
  reconsiderWorkerRest,
  type WorkerGone
} from '../turn-stops/worker-presence-report'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import {
  deriveWorkerOutputReferenceFromSavedState,
  releaseCommitFieldsForCapturedArchive
} from '../archives/worker-output-archive'
import { bounceUnreadWorkerMail } from '../reports/unread-worker-mail-bounce'

type WorkerState = WorkerDispatchRow['state'] | undefined

/** The coordinator asked for a stop: the worker going away is what it asked for. */
export function isWorkerStopRequested(state: WorkerState): boolean {
  return state === 'stopping' || state === 'stop_unknown'
}

/** A start still being decided reports its own outcome; a stop the coordinator asked for is no news. */
export function isWorkerStartOrStopUndecided(state: WorkerState): boolean {
  return state === 'starting' || state === 'start_unknown' || isWorkerStopRequested(state)
}

export type TerminalWorkerExit = {
  handle: string
  paneKey: string | undefined
  /** The ended process; another one in the same pane is another worker life. */
  processIncarnation: string | null
  error: string
  options: Parameters<OrchestrationDb['failDispatch']>[2]
  processExited: boolean
  /** True only when OS/host/provider confirmed process death (never synthetic failed-stop exits). */
  processDeathCertified?: boolean
  gone: Omit<WorkerGone, 'from'>
}

/** A terminal worker ended or was lost: its Dispatch fails and it owes the coordinator a report.
 *  Returns whether the surface had an active Dispatch. */
export function observeTerminalWorkerExit(
  db: OrchestrationDb,
  runtimeId: string,
  exit: TerminalWorkerExit,
  deps: WorkerTurnStopReportDeps
): boolean {
  // Pane identity survives handle reminting.
  const dispatch = db.getActiveDispatchForTerminal(exit.handle, exit.paneKey)
  if (!dispatch) {
    if (exit.processExited && exit.processDeathCertified === true && exit.processIncarnation) {
      releaseExitedStoppedOrAbandonedWorkerTerminal(db, exit.processIncarnation, deps.notify)
    }
    return false
  }
  observeWorkerEnd(
    db,
    runtimeId,
    dispatch,
    { ...exit, fence: exit.processIncarnation ?? exit.handle, from: exit.handle },
    deps
  )
  return true
}

function releaseExitedStoppedOrAbandonedWorkerTerminal(
  db: OrchestrationDb,
  processIncarnation: string,
  notify: WorkerTurnStopReportDeps['notify'],
  expectedOwnerDispatchId?: string
): void {
  const resource = db.getWorkerTerminalResourceByProcessIncarnation?.(processIncarnation)
  if (
    !resource ||
    (expectedOwnerDispatchId !== undefined &&
      resource.owner_dispatch_id !== expectedOwnerDispatchId) ||
    resource.ownership_state !== 'owned' ||
    isStructuredWorkerHandle(resource.terminal_handle) ||
    !(
      resource.release_state === 'not_requested' ||
      (resource.release_state === 'retained' && resource.retained_reason === 'user_requested')
    )
  ) {
    return
  }
  const owner = db.getWorkerDispatch?.(resource.owner_dispatch_id)
  if (owner?.state !== 'stopped' && owner?.state !== 'abandoned') {
    return
  }
  const settled = db.settleDeadWorkerTerminalRelease?.({
    requestingDispatchId: resource.owner_dispatch_id,
    resourceId: resource.id,
    processIncarnation,
    expected: resource,
    output: (current) =>
      releaseCommitFieldsForCapturedArchive(
        deriveWorkerOutputReferenceFromSavedState({ resource: current })
      )
  })
  if (settled?.disposition === 'released') {
    notify(`dispatch:${resource.owner_dispatch_id}`, 'status')
  }
}

export type WorkerEnd = Pick<
  TerminalWorkerExit,
  'error' | 'options' | 'processExited' | 'processDeathCertified' | 'gone'
> & {
  /** The ended process incarnation when known; never falls back to a terminal handle. */
  processIncarnation?: string | null
  /** The process or provider that ended. */
  fence: string
  from: string
}

/** A worker that ended without its coordinator asking: its Dispatch fails and it owes the coordinator
 *  a report. A stop the coordinator asked for settles quietly. */
export function observeWorkerEnd(
  db: OrchestrationDb,
  runtimeId: string,
  dispatch: DispatchContextRow,
  end: WorkerEnd,
  deps: WorkerTurnStopReportDeps
): void {
  // Only this runtime's in-flight stop waits for certified bound-process exit; stop_unknown or a prior runtime's stop settles now without tripping the circuit breaker.
  const state = db.getWorkerDispatch?.(dispatch.id)
  if (isWorkerStopRequested(state?.state)) {
    const certifiedIncarnation =
      end.processExited && end.processDeathCertified === true && end.processIncarnation
        ? end.processIncarnation
        : null
    const certifiedBoundExit =
      certifiedIncarnation !== null &&
      dispatch.process_incarnation !== null &&
      certifiedIncarnation === dispatch.process_incarnation
    if (certifiedBoundExit || state?.state !== 'stopping' || state.runtime_epoch !== runtimeId) {
      // Keep dispatch settlement separate from terminal release; release custody only on certified death of the bound process.
      db.settleWorkerStop(dispatch.id, { releaseTerminal: false })
      if (certifiedIncarnation) {
        releaseExitedStoppedOrAbandonedWorkerTerminal(
          db,
          certifiedIncarnation,
          deps.notify,
          dispatch.id
        )
      }
      bounceUnreadWorkerMail(db, dispatch.id, 'worker was stopped', deps.notify, 'stopped')
    }
    deps.usageLimitStall?.release(dispatch.id)
    return
  }
  let sent = false
  try {
    sent = observeWorker(
      db,
      { kind: 'local', dispatch },
      {
        presence: 'gone',
        fence: end.fence,
        legacyStopKey: 'gone',
        gone: { from: end.from, ...end.gone },
        settle: () => {
          const settled = db.failDispatch(dispatch.id, end.error, end.options)?.status
          return settled === 'failed' || settled === 'circuit_broken' ? settled : undefined
        }
      },
      deps
    )
    bounceUnreadWorkerMail(db, dispatch.id, end.error, deps.notify, 'ended')
    deps.usageLimitStall?.release(dispatch.id)
  } finally {
    if (!sent) {
      armPendingGoneReportRetry(db, dispatch.id, deps)
    }
  }
}

export function armPendingGoneReportRetry(
  db: OrchestrationDb,
  dispatchId: string,
  deps: WorkerTurnStopReportDeps
): void {
  const hasPendingReport = () => {
    if (deps.getDb() !== db) {
      return false
    }
    const presence = readWorkerPresence(db, dispatchId)
    if (presence?.presence !== 'gone' || presence.report === null) {
      return false
    }
    return (
      db.getDispatchContextById(dispatchId) !== undefined ||
      isPotentiallyLiveRemoteAttachment(db.getRemoteDispatchAttachment(dispatchId))
    )
  }
  if (deps.retryGoneReport && hasPendingReport()) {
    deps.retryGoneReport(
      dispatchId,
      async () =>
        hasPendingReport() && !reconsiderWorkerRest(db, dispatchId, deps) && hasPendingReport()
    )
  }
}

/** A paired server's worker has no local Dispatch; any exit it did not report reaches the Run home through the stop relay. */
export function observeRemoteWorkerExit(
  db: OrchestrationDb,
  exit: Pick<TerminalWorkerExit, 'handle' | 'processIncarnation' | 'gone'> & { paneKey: string },
  deps: WorkerTurnStopReportDeps
): void {
  const attachment = db.findActiveRemoteAttachmentForPane(exit.paneKey)
  // The coordinator's own worker-stop closes the terminal before it settles the attachment.
  if (
    !attachment ||
    isWorkerStopRequested(attachment.state) ||
    !db.isRemoteAttachmentProcessCurrent({
      dispatchId: attachment.dispatch_id,
      paneKey: exit.paneKey,
      processIncarnation: exit.processIncarnation
    })
  ) {
    return
  }
  let sent = false
  try {
    sent = observeWorker(
      db,
      { kind: 'remote', attachment },
      {
        presence: 'gone',
        fence: exit.processIncarnation ?? exit.handle,
        legacyStopKey: 'gone',
        gone: { from: exit.handle, ...exit.gone }
      },
      deps
    )
  } finally {
    if (!sent) {
      armPendingGoneReportRetry(db, attachment.dispatch_id, deps)
    }
  }
}
