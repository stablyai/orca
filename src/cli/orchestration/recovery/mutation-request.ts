import { randomUUID } from 'node:crypto'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import { readRetryRequestFlag } from './retry-request-flag'
import { orchestrationMutationRecoveryError } from './orchestration-mutation-recovery'
import { isReplyLost, isRequestUnsent } from '../../runtime/connection/client-error-recovery'
import { replayOnlyRecipientCheck } from './replay-only-recipient'

const MAX_RETRY_DELAY_MS = 15_000

export async function callOrchestrationMutation<TResult>(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  method: string,
  params: unknown,
  options?: Pick<RuntimeCallOptions, 'timeoutMs' | 'orchestrationCapability' | 'requestSelection'>,
  retryBudgetMs = 0
) {
  // Reuse one request id so retries replay the mutation instead of applying it twice.
  const retryRequest = readRetryRequestFlag(flags)
  const requestId = retryRequest ?? (retryBudgetMs > 0 ? randomUUID() : undefined)
  // A monotonic clock, so a wall-clock step neither stretches nor cuts the budget.
  const deadline = performance.now() + retryBudgetMs
  let sentError: RuntimeClientError | undefined
  // A reply lost after sending may have committed; until a reply settles it, it is the outcome to report.
  let sentWithoutReply: RuntimeClientError | undefined
  // Once a chain holding a possibly delivered attempt loses a reply, only a replay is safe:
  // exactly one, replay-only, and only to a runtime that proves it enforces that.
  let replyLost = false
  for (let delayMs = 1_000; ; delayMs = Math.min(delayMs * 2, MAX_RETRY_DELAY_MS)) {
    const replayOnly = replyLost && sentError !== undefined
    try {
      return requestId
        ? await client.call<TResult>(method, params, {
            ...options,
            orchestrationRequestId: requestId,
            ...(replayOnly
              ? {
                  orchestrationReplayOnly: true as const,
                  requestSelection: replayOnlyRecipientCheck(params)
                }
              : {})
          })
        : options
          ? await client.call<TResult>(method, params, options)
          : await client.call<TResult>(method, params)
    } catch (error) {
      const lost = isReplyLost(error)
      // The same request id replays a committed mutation or joins one still running, so a resend is safe.
      const retryable =
        lost ||
        (error instanceof RuntimeClientError &&
          (error.code === 'runtime_unavailable' ||
            (isRequestUnsent(error) &&
              (error.code === 'remote_runtime_unavailable' || error.code === 'runtime_timeout'))))
      const sent = !replayOnly && carriesRequestId(error) && !isRequestUnsent(error)
      replyLost ||= lost
      if (sent) {
        sentError = error
        if (lost) {
          sentWithoutReply ??= error
        }
      }
      // Callers without a budget never retry, even if the wall clock steps backward.
      if (
        retryable &&
        retryBudgetMs > 0 &&
        !replayOnly &&
        performance.now() + delayMs <= deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
        // The budget bounds when a retry starts, even if the timer fired late.
        if (performance.now() <= deadline) {
          continue
        }
      }
      // A later refusal or failure covers only its own attempt, never the possibly committed one.
      throw orchestrationMutationRecoveryError(
        sentWithoutReply ?? (sent ? error : (sentError ?? error)),
        {
          // Only a fresh id that never got past the contract check is known not to have run.
          unsent: !retryRequest && !sentError && isRequestUnsent(error),
          flags,
          method,
          asWorker: client.dispatchCapability !== undefined
        }
      )
    }
  }
}

function carriesRequestId(error: unknown): error is RuntimeClientError {
  const data: unknown = error instanceof RuntimeClientError ? error.data : undefined
  return (
    typeof data === 'object' &&
    data !== null &&
    'orchestrationRequestId' in data &&
    typeof data.orchestrationRequestId === 'string'
  )
}
