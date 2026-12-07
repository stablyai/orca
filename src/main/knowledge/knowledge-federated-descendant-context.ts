import { parseKnowledgeMemoryFlush } from '../../shared/knowledge/knowledge-memory-flush'
import {
  continueKnowledgeDelegation,
  parseKnowledgeDelegation
} from '../../shared/knowledge/knowledge-delegation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  parseKnowledgeFederatedOrigin,
  sameKnowledgeFederatedAudience
} from '../../shared/knowledge/knowledge-federated-origin'

export function knowledgeFederatedDescendantContext(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getRuntimeId'>,
  address: string,
  paneKey: string | undefined,
  additionalCheck: () => void,
  signal?: AbortSignal
) {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getActiveDispatchForIdentity(address, paneKey)
  const origin = parseKnowledgeFederatedOrigin(dispatch?.knowledge_federated_origin)
  if (!dispatch || !origin) {
    return null
  }
  const initialRoot = db.getRemoteDispatchAttachment(origin.homeDispatchId)
  const initialAudience = parseKnowledgeDelegation(initialRoot?.knowledge_audience)
  if (!initialAudience || !sameKnowledgeFederatedAudience(origin.delegation, initialAudience)) {
    throw new Error('Federated Knowledge helper audience changed')
  }
  const delegated = {
    ...origin.delegation,
    writesEnabled: origin.delegation.writesEnabled && initialAudience.writesEnabled
  }
  const wireOrigin = { ...origin, delegation: delegated }
  const assertCurrent = () => {
    signal?.throwIfAborted()
    additionalCheck()
    const current = db.getActiveDispatchForIdentity(address, paneKey)
    const root = db.getRemoteDispatchAttachment(origin.homeDispatchId)
    const rootDelegation = parseKnowledgeDelegation(root?.knowledge_audience)
    const continuation = rootDelegation
      ? continueKnowledgeDelegation(origin.delegation, rootDelegation)
      : null
    if (
      runtime.getOrchestrationDb() !== db ||
      current?.id !== dispatch.id ||
      current.consumer_generation !== dispatch.consumer_generation ||
      current.knowledge_memory_flush !== dispatch.knowledge_memory_flush ||
      current.capability_revoked_at !== null ||
      current.knowledge_federated_origin !== dispatch.knowledge_federated_origin ||
      db.isWorkerStopRequested(dispatch.id) ||
      !root ||
      !continuation ||
      !rootDelegation ||
      !sameKnowledgeFederatedAudience(origin.delegation, rootDelegation) ||
      JSON.stringify(continuation) !== JSON.stringify(wireOrigin.delegation) ||
      !['ready', 'succeeded', 'failed'].includes(root.state) ||
      root.home_run_id !== origin.homeRunId ||
      root.home_peer_fingerprint !== origin.homePeerFingerprint ||
      root.consumer_generation !== origin.attachmentGeneration ||
      root.runtime_epoch !== origin.runtimeEpoch ||
      origin.runtimeEpoch !== runtime.getRuntimeId()
    ) {
      throw new Error('Federated Knowledge helper origin changed or was revoked')
    }
  }
  assertCurrent()
  return {
    kind: 'dispatch' as const,
    memoryFlush: parseKnowledgeMemoryFlush(dispatch.knowledge_memory_flush) ?? undefined,
    route: 'federated' as const,
    origin: wireOrigin,
    runtimeEpoch: origin.runtimeEpoch,
    peerFingerprint: origin.homePeerFingerprint,
    conversationId: origin.homeDispatchId,
    peerRunId: origin.homeRunId,
    dispatchId: dispatch.id,
    rootDispatchId: origin.homeDispatchId,
    signal,
    assertCurrent,
    dispatch
  }
}
