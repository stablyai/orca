import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'
import { isPotentiallyLiveRemoteAttachment } from '../../db/federation/remote-attachment-liveness'
import {
  readWorkerPresence,
  type WorkerPresenceRow
} from '../../db/worker-presence/worker-presence-store'
import {
  observeWorker,
  reconsiderWorkerRest,
  type WorkerGone
} from '../turn-stops/worker-presence-report'
import {
  isApprovalRestFence,
  type WorkerTurnStopReportDeps
} from '../turn-stops/worker-turn-stop-report'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import {
  deriveWorkerOutputReferenceFromSavedState,
  releaseCommitFieldsForCapturedArchive
} from '../archives/worker-output-archive'
import { isEndedByStop, isStopTurnUnproven } from '../../db/worker-dispatch/worker-stop-turn-proof'
import { archiveFinishedCodexWorker } from '../../../rpc/methods/orchestration/worker/codex-worker-thread'
import { bounceUnreadWorkerMail } from '../reports/unread-worker-mail-bounce'

type WorkerState = WorkerDispatchRow['state'] | undefined

/** The coordinator asked for a stop: the worker going away is what it asked for. */
function isWorkerStopRequested(state: WorkerState): boolean {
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
  options: Parameters<OrchestrationDb['dispatchCompletion']['failDispatch']>[2]
  processExited: boolean
  /** True only when OS/host/provider confirmed process death (never synthetic failed-stop exits). */
  processDeathCertified?: boolean
  gone: Omit<WorkerGone, 'from'>
}

type TerminalWorkerExitDeps = WorkerTurnStopReportDeps & {
  /** Closes what the worker opened, once its exit settled the coordinator's stop. */
  closeStoppedWorkerTerminals?: (dispatchId: string) => void
}

/** A terminal worker ended or was lost: its Dispatch fails and it owes the coordinator a report.
 *  Returns whether the surface had an active Dispatch. */
export function observeTerminalWorkerExit(
  db: OrchestrationDb,
  runtimeId: string,
  exit: TerminalWorkerExit,
  deps: TerminalWorkerExitDeps
): boolean {
  // Pane identity survives handle reminting.
  const dispatch = db.dispatchLookup.getActiveDispatchForTerminal(exit.handle, exit.paneKey)
  if (dispatch) {
    observeWorkerEnd(
      db,
      runtimeId,
      dispatch,
      { ...exit, fence: exit.processIncarnation ?? exit.handle, from: exit.handle },
      deps
    )
  }
  if (exit.processExited && exit.processDeathCertified === true && exit.processIncarnation) {
    releaseExitedStoppedOrAbandonedWorkerTerminal(db, exit.processIncarnation, deps)
  }
  return dispatch !== undefined
}

function releaseExitedStoppedOrAbandonedWorkerTerminal(
  db: OrchestrationDb,
  processIncarnation: string,
  deps: TerminalWorkerExitDeps
): void {
  const resource =
    db.workerTerminals.getWorkerTerminalResourceByProcessIncarnation(processIncarnation)
  if (
    !resource ||
    resource.ownership_state !== 'owned' ||
    isStructuredWorkerHandle(resource.terminal_handle) ||
    !(
      resource.release_state === 'not_requested' ||
      (resource.release_state === 'retained' && resource.retained_reason === 'user_requested')
    )
  ) {
    return
  }
  const owner = db.workerDispatches.getWorkerDispatch(resource.owner_dispatch_id)
  if (owner?.state !== 'stopped' && owner?.state !== 'abandoned') {
    return
  }
  const settled = db.terminalReleases.settleDeadWorkerTerminalRelease({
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
    archiveFinishedCodexWorker(db, resource)
    deps.notify(`dispatch:${resource.owner_dispatch_id}`, 'status')
    if (isEndedByStop(owner)) {
      deps.closeStoppedWorkerTerminals?.(resource.owner_dispatch_id)
    }
  }
}

export type WorkerEnd = Pick<
  TerminalWorkerExit,
  'error' | 'options' | 'processExited' | 'processDeathCertified' | 'gone'
> & {
  /** The process or provider that ended. */
  fence: string
  from: string
}

/** Working, or waiting on an approval its unfinished turn asked for. */
function isMidTurn(presence: WorkerPresenceRow | null): boolean {
  return (
    presence?.presence === 'working' ||
    (presence?.presence === 'prompt' && isApprovalRestFence(presence.fence))
  )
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
  // Only this runtime's in-flight stop claims the outcome; durable stopping rows from a crashed runtime cannot absorb later failures.
  const state = db.workerDispatches.getWorkerDispatch(dispatch.id)
  const stopInFlight = state?.state === 'stopping' && state.runtime_epoch === runtimeId
  // An unproven turn keeps its stop's outcome whenever the exit arrives, even one that leaves the pane open.
  const claimsAnyExit = stopInFlight || (state !== undefined && isStopTurnUnproven(state))
  const stopRequested = isWorkerStopRequested(state?.state)
  // An earlier stop is proven only by its own process's certified death, which any other end may not be.
  const stopProven =
    stopRequested && end.processDeathCertified && end.fence === dispatch.process_incarnation
  if (claimsAnyExit || stopProven) {
    if (end.processExited || !stopInFlight) {
      // The certified exit releases an earlier stop's terminal itself, keeping the worker's output.
      const processExited =
        end.processExited && (claimsAnyExit || isStructuredWorkerHandle(end.from))
      const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)
      db.workerStops.settleWorkerStop(dispatch.id, { error: end.error, processExited })
      archiveFinishedCodexWorker(db, resource)
      bounceUnreadWorkerMail(db, dispatch.id, 'worker was stopped', deps.notify, 'stopped')
    }
    deps.usageLimitStall?.release(dispatch.id)
    return
  }
  const bounceKind = end.gone.closedBy ? 'closed' : 'ended'
  // Any other end of an earlier stop settles the Dispatch as failed, but sends no mail.
  if (stopRequested) {
    db.dispatchCompletion.failDispatch(dispatch.id, end.error, end.options)
    bounceUnreadWorkerMail(db, dispatch.id, end.error, deps.notify, bounceKind)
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
        gone: {
          from: end.from,
          ...end.gone,
          // Only an end that cut a turn short can move the worker to a fallback agent.
          ...(isMidTurn(readWorkerPresence(db, dispatch.id)) ? { midTurn: true as const } : {})
        },
        settle: () => {
          const settled = db.dispatchCompletion.failDispatch(
            dispatch.id,
            end.error,
            end.options
          )?.status
          return settled === 'failed' || settled === 'circuit_broken' ? settled : undefined
        }
      },
      deps
    )
    bounceUnreadWorkerMail(db, dispatch.id, end.error, deps.notify, bounceKind)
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
      db.dispatches.getDispatchContextById(dispatchId) !== undefined ||
      isPotentiallyLiveRemoteAttachment(
        db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
      )
    )
  }
  // A failing read must not lose the retry: each try reads again and backs off.
  const mayHavePendingReport = () => {
    try {
      return hasPendingReport()
    } catch {
      return true
    }
  }
  if (deps.retryGoneReport && mayHavePendingReport()) {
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
  const attachment = db.remoteStops.findActiveRemoteAttachmentForPane(exit.paneKey)
  // The coordinator's own worker-stop closes the terminal before it settles the attachment.
  if (
    !attachment ||
    isWorkerStopRequested(attachment.state) ||
    !db.remoteAuthority.isRemoteAttachmentProcessCurrent({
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
