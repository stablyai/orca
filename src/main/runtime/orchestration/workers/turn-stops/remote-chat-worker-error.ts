// A paired server's chat worker: its Dispatch lives at the Run home, held here as an attachment.
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { resolveStructuredWorkerIdentityForSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { observeWorker } from './worker-presence-report'
import { settleCurrentChatWorkerTurn } from './chat-worker-turn-failure-recovery'
import {
  workerTurnStopDispatchId,
  type WorkerRequestError,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export const REQUEST_FENCE = 'request:'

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
export async function reportRemoteChatWorkerError(
  db: OrchestrationDb,
  request: StructuredAgentSessionRequestFailure,
  remote: { target: WorkerTurnStopDispatch; worker: string },
  turnFailure: { turnKey: string; requestError: WorkerRequestError },
  deps: WorkerTurnStopReportDeps
): Promise<void> {
  if (!request.turn) {
    return
  }
  const dispatchId = workerTurnStopDispatchId(remote.target)
  await settleCurrentChatWorkerTurn(
    db,
    request.turn,
    remote.target,
    { ...turnFailure, from: remote.worker },
    deps,
    () => {
      const worker = chatWorkerRemoteAttachment(request.sessionId, db)
      return worker?.worker === remote.worker &&
        workerTurnStopDispatchId(worker.target) === dispatchId
        ? worker.target
        : undefined
    },
    (target) =>
      observeWorker(
        db,
        target,
        {
          presence: 'at-rest',
          fence: `${REQUEST_FENCE}${request.sessionId}:${request.kind}:${request.id}`,
          legacyStopKey: `request:${request.kind}:${request.id}`,
          rest: {
            from: remote.worker,
            reason: 'errored',
            lastOutput: undefined,
            requestError: turnFailure.requestError
          }
        },
        deps
      )
  )
}
