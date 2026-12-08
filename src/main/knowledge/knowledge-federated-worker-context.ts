import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { knowledgeFederatedOriginSchema } from '../../shared/knowledge/knowledge-federated-origin'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function knowledgeFederatedWorkerContext(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getRuntimeId'>,
  paneKey: string | undefined,
  processIncarnation: string | undefined,
  additionalCheck: () => void,
  signal?: AbortSignal
) {
  if (!paneKey || !processIncarnation) {
    return null
  }
  const db = runtime.getOrchestrationDb()
  const attachment = db.findActiveRemoteAttachmentForPane(paneKey)
  if (
    !attachment ||
    attachment.process_incarnation !== processIncarnation ||
    !attachment.knowledge_audience
  ) {
    return null
  }
  const assertCurrent = () => {
    signal?.throwIfAborted()
    additionalCheck()
    const current = db.getRemoteDispatchAttachment(attachment.dispatch_id)
    if (
      runtime.getOrchestrationDb() !== db ||
      current?.state !== 'ready' ||
      current.pane_key !== attachment.pane_key ||
      current.process_incarnation !== processIncarnation ||
      current.consumer_generation !== attachment.consumer_generation ||
      current.home_peer_fingerprint !== attachment.home_peer_fingerprint ||
      current.home_run_id !== attachment.home_run_id ||
      current.knowledge_audience !== attachment.knowledge_audience ||
      current.runtime_epoch !== runtime.getRuntimeId() ||
      current.runtime_epoch !== attachment.runtime_epoch
    ) {
      throw new Error('Federated Knowledge attachment changed or was revoked')
    }
  }
  assertCurrent()
  const origin = knowledgeFederatedOriginSchema.parse({
    format: 'knowledge-federated-origin-v1',
    homeDispatchId: attachment.dispatch_id,
    homeRunId: attachment.home_run_id,
    homePeerFingerprint: attachment.home_peer_fingerprint,
    runtimeEpoch: attachment.runtime_epoch,
    attachmentGeneration: attachment.consumer_generation,
    delegation: parseKnowledgeDelegation(attachment.knowledge_audience)
  })
  return {
    origin,
    kind: 'attachment' as const,
    memoryFlush: origin.delegation.memoryFlush,
    route: 'federated' as const,
    runtimeEpoch: attachment.runtime_epoch,
    peerFingerprint: attachment.home_peer_fingerprint,
    conversationId: attachment.dispatch_id,
    peerRunId: attachment.home_run_id,
    dispatchId: attachment.dispatch_id,
    rootDispatchId: attachment.dispatch_id,
    signal,
    assertCurrent,
    dispatch: { id: attachment.dispatch_id }
  }
}
