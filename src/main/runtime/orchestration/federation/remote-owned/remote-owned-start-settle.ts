import { OrchestrationError } from '../../orchestration-error'
import { errorData, failedBeforeSending, serverNeverAnswered } from './remote-owned-answers'

/** What a start's failure says about its reservation: adopt the Dispatch it names, free it, mark
 *  it never sent, or keep it for the server's queue to answer. `earlierMayRun`: kept only because
 *  an earlier attempt under the same key may have reached the server, which the caller reports as
 *  an unknown outcome rather than as no effects. */
export function unansweredStartSettlement(
  error: unknown,
  nothingSent: boolean
): {
  named: string | undefined
  release: boolean
  markNeverSent: boolean
  earlierMayRun: boolean
} {
  const data = errorData(error)
  const named = typeof data?.dispatchId === 'string' ? data.dispatchId : undefined
  const outcomeUnknown =
    (error instanceof OrchestrationError && error.code === 'operation_unknown') ||
    (serverNeverAnswered(error) && data?.effectsApplied !== false)
  // This attempt never left, but an earlier one under the same key may have reached the server:
  // its reservation stays, so that attempt's answer is still recorded and no second start runs.
  const unsentAfterSend = !nothingSent && failedBeforeSending(error)
  const release = !named && !outcomeUnknown && !unsentAfterSend
  return {
    named,
    release,
    markNeverSent: !named && !release && nothingSent && failedBeforeSending(error),
    earlierMayRun: !named && !outcomeUnknown && unsentAfterSend
  }
}

/** A refusal before sending that cannot say the start had no effect: an earlier attempt of it might. */
export function earlierAttemptMayRun(server: string): OrchestrationError {
  return new OrchestrationError(
    'operation_unknown',
    `This attempt was not sent to ${server}, but an earlier attempt of the same start may have reached it, so Orca keeps the Task placed there. Retry with the same request to learn its outcome.`
  )
}
