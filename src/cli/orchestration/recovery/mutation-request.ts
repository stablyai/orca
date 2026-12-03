import { randomUUID } from 'node:crypto'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import { readRetryRequestFlag } from './retry-request-flag'
import { orchestrationMutationRecoveryError } from './orchestration-mutation-recovery'
import { isRequestUnsent } from '../../runtime/connection/client-error-recovery'
import { replayOnlyRecipientCheck } from './replay-only-recipient'

export type RetryAfterOutage = (error: unknown) => Promise<boolean>

/** Share the monotonic deadline and backoff across receipt reads and the keyed send. */
export function orchestrationRetryWindow(budgetMs: number): RetryAfterOutage {
  const deadline = performance.now() + budgetMs
  let delayMs = 1_000
  return async (error) => {
    if (
      !(error instanceof RuntimeClientError) ||
      (error.code !== 'runtime_unavailable' && error.code !== 'runtime_timeout') ||
      performance.now() + delayMs > deadline
    ) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    delayMs = Math.min(delayMs * 2, 15_000)
    return performance.now() <= deadline
  }
}

export async function callOrchestrationMutation<TResult>(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  method: string,
  params: unknown,
  options?: Pick<
    RuntimeCallOptions,
    'timeoutMs' | 'orchestrationCapability' | 'orchestrationReplayOnly' | 'requestSelection'
  >,
  retryAfterOutage?: RetryAfterOutage
) {
  // Reuse one request id so retries replay the mutation instead of applying it twice.
  const retryRequest = readRetryRequestFlag(flags)
  const requestId = retryRequest ?? (retryAfterOutage ? randomUUID() : undefined)
  let sentError: RuntimeClientError | undefined
  // A timeout after sending may have committed; until a reply settles it, it is the outcome to report.
  let sentTimeout: RuntimeClientError | undefined
  // Once a chain holding a possibly delivered attempt meets a timeout, only a replay is safe:
  // exactly one, replay-only, and only to a runtime that proves it enforces that.
  let timedOut = false
  for (;;) {
    const replayOnly = options?.orchestrationReplayOnly || (timedOut && sentError !== undefined)
    try {
      return requestId
        ? await client.call<TResult>(method, params, {
            ...options,
            orchestrationRequestId: requestId,
            ...(replayOnly
              ? {
                  orchestrationReplayOnly: true as const,
                  requestSelection: replayOnlyRecipientCheck(params, options?.requestSelection)
                }
              : {})
          })
        : options
          ? await client.call<TResult>(method, params, options)
          : await client.call<TResult>(method, params)
    } catch (error) {
      const sent = !replayOnly && carriesRequestId(error) && !isRequestUnsent(error)
      timedOut ||= error instanceof RuntimeClientError && error.code === 'runtime_timeout'
      if (sent) {
        sentError = error
        if (error.code === 'runtime_timeout') {
          sentTimeout ??= error
        }
      }
      if (!replayOnly && (await retryAfterOutage?.(error))) {
        continue
      }
      // A later refusal or failure covers only its own attempt, never the possibly committed timeout.
      throw orchestrationMutationRecoveryError(
        sentTimeout ?? (sent ? error : (sentError ?? error)),
        {
          unsent:
            !replayOnly &&
            (!retryRequest || flags.has('retry-unsent-report')) &&
            !sentError &&
            isRequestUnsent(error),
          flags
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
