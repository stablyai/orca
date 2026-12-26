import { isTerminalPromptMutation } from '../../../../shared/orchestration/orchestration-rpc-contract'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RpcRequest, RpcResponse } from '../core'

// Keyed by the thrown error itself, so its class and own wire data stay as they are.
const effectFreeRefusals = new WeakSet<Error>()

// An agent start or wake that may have completed leaves the outcome unknown, not refused.
const UNKNOWN_OUTCOME_CODES: ReadonlySet<string> = new Set([
  'operation_unknown',
  'agent_session_operation_unknown'
])

/** A durable mutation refused before any effect: its request ID keeps no receipt to replay. */
export function markEffectFreeRefusal(error: unknown): unknown {
  if (error instanceof Error) {
    // Runtime refusals are plain Errors whose message is the wire code.
    const code = error instanceof OrchestrationError ? error.code : error.message
    if (!UNKNOWN_OUTCOME_CODES.has(code)) {
      effectFreeRefusals.add(error)
    }
  }
  return error
}

/** Adds effectsApplied:false to the data the error's own mapping produced. */
export function withEffectFreeRefusal(
  request: RpcRequest,
  error: unknown,
  response: RpcResponse
): RpcResponse {
  // A shared wake failure reaches other routes as the same object; only these routes prove no effect.
  if (
    response.ok ||
    !(error instanceof Error) ||
    !effectFreeRefusals.has(error) ||
    !(
      request.method === 'agent.launchReplay' ||
      isTerminalPromptMutation(request.method, request.params)
    )
  ) {
    return response
  }
  const own = response.error.data ?? {}
  if (typeof own !== 'object' || own === null || Array.isArray(own)) {
    return response
  }
  return { ...response, error: { ...response.error, data: { ...own, effectsApplied: false } } }
}
