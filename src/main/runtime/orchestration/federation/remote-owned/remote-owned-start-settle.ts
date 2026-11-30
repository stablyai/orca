import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { recordRemoteStart, releaseRemotePlacement } from '../../db/remote-owned/remote-placements'
import { markRemotePlacementNeverSent } from '../../db/remote-owned/remote-placement-hold'
import { errorData, failedBeforeSending, serverNeverAnswered } from './remote-owned-answers'

/** What a start's failure says about its reservation: adopt the Dispatch it names, keep it for the
 *  server's queue to answer, or free it. True when it is kept only because an earlier attempt under
 *  the same key may have reached the server, which the caller then reports as an unknown outcome. */
export function settleUnansweredStart(
  runtime: OrcaRuntimeService,
  conversationId: string,
  taskId: string,
  key: string,
  error: unknown,
  createdByStart: boolean,
  nothingSent: boolean,
  sendAttempt: number
): boolean {
  const db = runtime.getOrchestrationDb()
  const data = errorData(error)
  const named = typeof data?.dispatchId === 'string' ? data.dispatchId : undefined
  const outcomeUnknown =
    (error instanceof OrchestrationError && error.code === 'operation_unknown') ||
    (serverNeverAnswered(error) && data?.effectsApplied !== false)
  // This attempt never left, but an earlier one under the same key may have reached the server:
  // its reservation stays, so that attempt's answer is still recorded and no second start runs.
  const earlierMayRun = !nothingSent && failedBeforeSending(error)
  if (named) {
    recordRemoteStart(db, { conversationId, taskId, dispatchId: named, requestKey: key })
  } else if (!outcomeUnknown && !earlierMayRun) {
    releaseRemotePlacement(db, taskId, key, { createdByStart })
  } else if (nothingSent && failedBeforeSending(error)) {
    markRemotePlacementNeverSent(db, taskId, key, sendAttempt)
  }
  return !named && !outcomeUnknown && earlierMayRun
}

/** A refusal before sending that cannot say the start had no effect: an earlier attempt of it might. */
export function earlierAttemptMayRun(server: string): OrchestrationError {
  return new OrchestrationError(
    'operation_unknown',
    `This attempt was not sent to ${server}, but an earlier attempt of the same start may have reached it, so Orca keeps the Task placed there. Retry with the same request to learn its outcome.`
  )
}
