// Lazily binds Antigravity's loopback orchestration MCP relay to a runtime's structured session host.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { isStructuredWorkerSession } from '../addressing/orchestration-party'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { AntigravityOrchestrationMcpGrant } from './antigravity-orchestration-mcp-contract'
import type { AntigravityOrchestrationMcpRelay } from './antigravity-orchestration-mcp-relay'

export function createAntigravityOrchestrationMcpResolver(deps: {
  runtime: OrcaRuntimeService | undefined
  getExistingOrchestrationDb: () => OrchestrationDb | null
  hasActiveDispatch: (sessionId: string) => boolean
  isBotHome: ((workspaceId: string) => boolean) | undefined
}): (record: AgentSessionRecord) => Promise<AntigravityOrchestrationMcpGrant | null> {
  let relayPromise: Promise<AntigravityOrchestrationMcpRelay> | null = null
  const getRelay = (runtime: OrcaRuntimeService): Promise<AntigravityOrchestrationMcpRelay> => {
    relayPromise ??= (async () => {
      const [{ RpcDispatcher }, { ORCHESTRATION_METHODS }, { AntigravityOrchestrationMcpRelay }] =
        await Promise.all([
          import('../../rpc/dispatcher'),
          import('../../rpc/methods/orchestration/orchestration'),
          import('./antigravity-orchestration-mcp-relay')
        ])
      const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
      return new AntigravityOrchestrationMcpRelay(runtime, dispatcher)
    })().catch((error: unknown) => {
      relayPromise = null
      throw error
    })
    return relayPromise
  }

  return async (record) => {
    if (record.provider !== 'antigravity' || !deps.runtime) {
      return null
    }
    const db = deps.getExistingOrchestrationDb()
    let isWorker = deps.hasActiveDispatch(record.sessionId)
    if (!isWorker && isOrcaSessionId(record.sessionId)) {
      try {
        isWorker = isStructuredWorkerSession(record.sessionId, db)
      } catch {
        // Fail closed: never grant bot role when worker ownership cannot be verified.
        return null
      }
    }
    if (isWorker) {
      return (await getRelay(deps.runtime)).grantForSession(record.sessionId, 'worker')
    }
    if (deps.isBotHome?.(record.location.workspaceId)) {
      return (await getRelay(deps.runtime)).grantForSession(record.sessionId, 'bot')
    }
    return null
  }
}
