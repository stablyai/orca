// A paired server's chat worker: its Dispatch lives at the Run home, held here as an attachment.
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { resolveStructuredWorkerIdentityForSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeWorker } from './worker-presence-report'
import { settleFailedWorkerTurn, settleOrReportFailedTurn } from './worker-turn-failure-settlement'
import {
  workerTurnStopDispatchId,
  type WorkerRequestError,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export const REQUEST_FENCE = 'request:'

/** Its worker began another turn, or rested after one, since the failure: other failed requests'
 *  reports aside, that is the newer news. */
export function movedOnSince(
  db: OrchestrationDb,
  dispatchId: string,
  seen: number | undefined
): boolean {
  const now = readWorkerPresence(db, dispatchId)
  return now !== null && now.generation !== seen && !now.fence?.startsWith(REQUEST_FENCE)
}

/** A paired server's structured worker: its Dispatch lives at the Run home, held here as an attachment. */
export function chatWorkerRemoteAttachment(
  sessionId: string,
  db: OrchestrationDb
): { target: WorkerTurnStopDispatch; worker: string } | null {
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const attachment = worker?.paneKey && db.findActiveRemoteAttachmentForPane(worker.paneKey)
  return worker && attachment
    ? { target: { kind: 'remote', attachment }, worker: worker.handle }
    : null
}

/** A paired server's chat: its failed attempt settles at the Run home, else it rests on its error as
 *  a local chat's would, which mail and later reconsideration still report. */
export function reportRemoteChatWorkerError(
  db: OrchestrationDb,
  request: StructuredAgentSessionRequestFailure,
  remote: { target: WorkerTurnStopDispatch; worker: string },
  facts: {
    requestError: WorkerRequestError
    turnFailure: { turnKey: string; requestError: WorkerRequestError } | null
    idle: () => boolean
    seen: number | undefined
    deps: WorkerTurnStopReportDeps
  }
): void {
  // Other failures of a paired chat were never reported here.
  const turnFailure = facts.turnFailure
  if (!turnFailure) {
    return
  }
  // Read again after the journal read: the worker may have reported, been stopped, or moved on, and a
  // busy agent's failure is stale.
  const dispatchId = workerTurnStopDispatchId(remote.target)
  const current = () => {
    const now = chatWorkerRemoteAttachment(request.sessionId, db)
    return now &&
      workerTurnStopDispatchId(now.target) === dispatchId &&
      !movedOnSince(db, dispatchId, facts.seen) &&
      facts.idle()
      ? now
      : null
  }
  const worker = current()
  if (!worker) {
    return
  }
  settleOrReportFailedTurn(
    {
      settle: () => {
        const now = current()
        return now
          ? settleFailedWorkerTurn(db, now.target, { ...turnFailure, from: now.worker }, facts.deps)
          : 'settled'
      },
      report: () =>
        observeWorker(
          db,
          worker.target,
          {
            presence: 'at-rest',
            fence: `${REQUEST_FENCE}${request.sessionId}:${request.kind}:${request.id}`,
            legacyStopKey: `request:${request.kind}:${request.id}`,
            rest: {
              from: worker.worker,
              reason: 'errored',
              lastOutput: undefined,
              requestError: facts.requestError
            }
          },
          facts.deps
        ),
      stillCurrent: () => current() !== null
    },
    facts.deps
  )
}
