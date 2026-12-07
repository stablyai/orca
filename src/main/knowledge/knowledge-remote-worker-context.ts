import { parseKnowledgeMemoryFlush } from '../../shared/knowledge/knowledge-memory-flush'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function knowledgeRemoteWorkerContext(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  address: string,
  paneKey: string | undefined,
  additionalCheck: () => void,
  signal?: AbortSignal
) {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getActiveDispatchForIdentity(address, paneKey)
  if (!dispatch) {
    return null
  }
  const peer = db.getPeerRun(dispatch.run_id)
  if (!peer) {
    return null
  }
  let root = dispatch
  const visited = new Set<string>()
  while (root.creator_dispatch_id || root.follow_up_of_dispatch_id) {
    if (visited.has(root.id)) {
      throw new Error('Remote Knowledge worker lineage is cyclic')
    }
    visited.add(root.id)
    const prior = db.getDispatchContextById(
      root.creator_dispatch_id ?? root.follow_up_of_dispatch_id!
    )
    if (!prior || prior.run_id !== dispatch.run_id) {
      throw new Error('Remote Knowledge worker lineage is unavailable')
    }
    root = prior
  }
  const assertCurrent = () => {
    signal?.throwIfAborted()
    additionalCheck()
    const current = db.getActiveDispatchForIdentity(address, paneKey)
    const currentPeer = db.getPeerRun(dispatch.run_id)
    if (
      runtime.getOrchestrationDb() !== db ||
      current?.id !== dispatch.id ||
      current.consumer_generation !== dispatch.consumer_generation ||
      current.knowledge_memory_flush !== dispatch.knowledge_memory_flush ||
      current.capability_revoked_at !== null ||
      db.isWorkerStopRequested(dispatch.id) ||
      currentPeer?.state !== 'open' ||
      currentPeer.peer_fingerprint !== peer.peer_fingerprint ||
      currentPeer.conversation_id !== peer.conversation_id ||
      currentPeer.home_run_id !== peer.home_run_id
    ) {
      throw new Error('Remote Knowledge worker authority changed or was revoked')
    }
  }
  assertCurrent()
  return {
    kind: 'dispatch' as const,
    memoryFlush: parseKnowledgeMemoryFlush(dispatch.knowledge_memory_flush) ?? undefined,
    peerFingerprint: peer.peer_fingerprint,
    conversationId: peer.conversation_id,
    peerRunId: peer.run_id,
    dispatchId: dispatch.id,
    rootDispatchId: root.id,
    signal,
    assertCurrent,
    dispatch
  }
}
