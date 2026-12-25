import { RemoteRuntimeClientError } from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import { OrchestrationError } from '../../orchestration-error'
import { serverAnswered } from './remote-owed-actions'
import { failedBeforeSending } from './remote-owned-answers'

const RESEND_DELAY_MS = 1_000

/** Sends a start again, under its one request ID, while the connection keeps dropping: the server
 *  joins or replays a start it already took, so a lost reply never becomes a second worker. */
export async function resendLostStart(
  budgetMs: number,
  send: (timeoutMs: number) => Promise<unknown>
): Promise<unknown> {
  const deadline = Date.now() + budgetMs
  let lost: RemoteRuntimeClientError | undefined
  for (;;) {
    try {
      return await send(Math.max(1, deadline - Date.now()))
    } catch (error) {
      const unsent = failedBeforeSending(error)
      if (!unsent && error instanceof RemoteRuntimeClientError) {
        lost = error
      } else if (!lost || (!unsent && serverAnswered(error) && !refusedByContract(error))) {
        throw error
      }
      const mayRecover = unsent || (error === lost && lost.code === 'remote_runtime_unavailable')
      if (!mayRecover || Date.now() + RESEND_DELAY_MS >= deadline) {
        // A resend that never left says nothing about the send before it.
        throw lost
      }
      await new Promise((resolve) => setTimeout(resolve, RESEND_DELAY_MS))
    }
  }
}

/** Refused before the start is looked at, so it says nothing about the send whose reply was lost. */
function refusedByContract(error: unknown): boolean {
  return error instanceof OrchestrationError && error.code === 'orchestration_migration_required'
}
