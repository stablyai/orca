import {
  agentCreateFailureStatus,
  type RuntimeCreateAgentSessionRequest
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { createAgentSessionOperationId } from './agent-session-operation-id'
import { RuntimeRpcCallError } from '../../../rpc/calls/runtime-rpc-result'

const MAX_AMBIGUOUS_CREATE_ATTEMPTS = 2

export type AgentSessionCreateOperation = {
  readonly clientOperationId: string
  run<TResult>(
    invoke: (clientOperationId: string) => Promise<TResult>,
    recover?: (error: RuntimeRpcCallError) => Promise<TResult>
  ): Promise<TResult>
}

function isAmbiguousCreateFailure(error: unknown): boolean {
  // Only transport loss permits another create attempt. Structured failures use lookup only.
  return (
    !(error instanceof RuntimeRpcCallError) &&
    !(error instanceof Error && error.name === 'AbortError')
  )
}

export function createAgentSessionCreateOperation(): AgentSessionCreateOperation {
  const clientOperationId = createAgentSessionOperationId()
  return {
    clientOperationId,
    async run(invoke, recover) {
      let lastError: unknown
      for (let attempt = 0; attempt < MAX_AMBIGUOUS_CREATE_ATTEMPTS; attempt += 1) {
        try {
          return await invoke(clientOperationId)
        } catch (error) {
          // A lookup cannot spawn a terminal, even after the last create attempt.
          if (
            recover &&
            error instanceof RuntimeRpcCallError &&
            agentCreateFailureStatus(error.response.error) === 'unconfirmed'
          ) {
            return recover(error)
          }
          lastError = error
          if (!isAmbiguousCreateFailure(error)) {
            throw error
          }
        }
      }
      throw lastError
    }
  }
}

export function withAgentSessionCreateOperationId(
  request: Omit<RuntimeCreateAgentSessionRequest, 'clientOperationId'>,
  clientOperationId: string
): RuntimeCreateAgentSessionRequest {
  return { ...request, clientOperationId }
}
