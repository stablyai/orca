import { randomUUID } from 'node:crypto'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import { readRetryRequestFlag } from './retry-request-flag'
import { orchestrationMutationRecoveryError } from './orchestration-mutation-recovery'
import { isReplyLost, isRequestUnsent } from '../../runtime/connection/client-error-recovery'
import { replayOnlyRecipientCheck } from './replay-only-recipient'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod, UntypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'

const MAX_RETRY_DELAY_MS = 15_000

type MutationOptions = Pick<
  RuntimeCallOptions,
  'timeoutMs' | 'orchestrationCapability' | 'requestSelection'
>

export async function callOrchestrationMutation<
  Method extends Extract<TypedReplyMethod, `orchestration.${string}`>
>(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  method: Method,
  params: RpcSendParams<Method>,
  options?: MutationOptions,
  retryBudgetMs?: number
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export async function callOrchestrationMutation<TResult, Method extends string = string>(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  method: UntypedReplyMethod<Method, string>,
  params: unknown,
  options?: MutationOptions,
  retryBudgetMs?: number
): Promise<RuntimeRpcSuccess<NoInfer<TResult>>>
export async function callOrchestrationMutation<TResult>(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  method: string,
  params: unknown,
  options?: MutationOptions,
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
