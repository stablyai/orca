// Lazily binds Antigravity's loopback orchestration MCP relay to a runtime's structured session host.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { isStructuredWorkerSession } from '../addressing/orchestration-party'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { AntigravityOrchestrationMcpGrant } from './antigravity-orchestration-mcp-contract'
import type { AntigravityOrchestrationMcpRelay } from './antigravity-orchestration-mcp-relay'

export type AntigravityOrchestrationMcpResolver = {
  resolve: (record: AgentSessionRecord) => Promise<AntigravityOrchestrationMcpGrant | null>
  dispose: () => void
}

export function createAntigravityOrchestrationMcpResolver(deps: {
  runtime: OrcaRuntimeService | undefined
  getExistingOrchestrationDb: () => OrchestrationDb | null
  hasActiveDispatch: (sessionId: string) => boolean
  isBotHome: ((workspaceId: string) => boolean) | undefined
}): AntigravityOrchestrationMcpResolver {
  let relayPromise: Promise<AntigravityOrchestrationMcpRelay> | null = null
  let activeRelay: AntigravityOrchestrationMcpRelay | null = null
  let disposed = false
  const getRelay = (runtime: OrcaRuntimeService): Promise<AntigravityOrchestrationMcpRelay> => {
    relayPromise ??= (async () => {
      const [{ RpcDispatcher }, { ORCHESTRATION_METHODS }, { AntigravityOrchestrationMcpRelay }] =
        await Promise.all([
          import('../../rpc/dispatcher'),
          import('../../rpc/methods/orchestration/orchestration'),
          import('./antigravity-orchestration-mcp-relay')
        ])
      const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
      const relay = new AntigravityOrchestrationMcpRelay(runtime, dispatcher)
      if (disposed) {
        relay.close()
        throw new Error('Antigravity orchestration MCP relay disposed.')
      }
      activeRelay = relay
      return relay
    })().catch((error: unknown) => {
      relayPromise = null
      throw error
    })
    return relayPromise
  }

  const resolve = async (
    record: AgentSessionRecord
  ): Promise<AntigravityOrchestrationMcpGrant | null> => {
    if (disposed || record.provider !== 'antigravity' || !deps.runtime) {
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
    if (!isWorker && !deps.isBotHome?.(record.location.workspaceId)) {
      return null
    }
    const role = isWorker ? 'worker' : 'bot'
    const relay = await getRelay(deps.runtime)
    if (disposed) {
      return null
    }
    const grant = await relay.grantForSession(record.sessionId, role)
    if (disposed) {
      grant.release()
      return null
    }
    return grant
  }

  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    const relay = activeRelay
    activeRelay = null
    if (relay) {
      relay.close()
      return
    }
    const pending = relayPromise
    relayPromise = null
    if (pending) {
      void pending.then(
        (resolved) => resolved.close(),
        () => undefined
      )
    }
  }

  return { resolve, dispose }
}
