import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import { knowledgeFederatedDescendantContext } from './knowledge-federated-descendant-context'
import { knowledgeRemoteWorkerContext } from './knowledge-remote-worker-context'

export function knowledgeRemoteNativeContext(
  runtime: OrcaRuntimeService,
  sessionId: string,
  signal?: AbortSignal
) {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId)
  if (!store || !record || !isOrcaSessionId(sessionId)) {
    return null
  }
  const party = resolveOrcaSessionParty(sessionId, runtime.getOrchestrationDb(), store)
  const additionalCheck = () => {
    const current = store.getRecord(sessionId)
    if (!current || current.currentFence !== record.currentFence) {
      throw new Error('Remote Knowledge context session ownership changed')
    }
  }
  const captured =
    knowledgeFederatedDescendantContext(
      runtime,
      party.address,
      party.paneKey ?? undefined,
      additionalCheck,
      signal
    ) ??
    knowledgeRemoteWorkerContext(
      runtime,
      party.address,
      party.paneKey ?? undefined,
      additionalCheck,
      signal
    )
  return captured ? { captured, record } : null
}
