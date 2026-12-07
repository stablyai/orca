import { knowledgeFederatedOriginSchema } from '../../../../shared/knowledge/knowledge-federated-origin'
import { parseKnowledgeDelegation } from '../../../../shared/knowledge/knowledge-delegation'
import type { RemoteDispatchAttachmentRow } from './orchestration-records'

export type DispatchKnowledgeSnapshot = {
  knowledge_audience?: string | null
  knowledge_memory_flush?: string | null
  knowledge_federated_origin?: string | null
}

export function dispatchKnowledgeParent(
  parent:
    | { kind: 'local'; row: DispatchKnowledgeSnapshot }
    | { kind: 'remote'; row: RemoteDispatchAttachmentRow }
    | null
): DispatchKnowledgeSnapshot | null {
  if (!parent || parent.kind === 'local') {
    return parent?.row ?? null
  }
  const row = parent.row
  const delegated = parseKnowledgeDelegation(row.knowledge_audience)
  const origin =
    row.state === 'ready' && row.pane_key && row.process_incarnation && delegated
      ? knowledgeFederatedOriginSchema.parse({
          format: 'knowledge-federated-origin-v1',
          homeDispatchId: row.dispatch_id,
          homeRunId: row.home_run_id,
          homePeerFingerprint: row.home_peer_fingerprint,
          runtimeEpoch: row.runtime_epoch,
          attachmentGeneration: row.consumer_generation,
          delegation: delegated
        })
      : null
  return {
    knowledge_audience: null,
    knowledge_federated_origin: origin ? JSON.stringify(origin) : null,
    knowledge_memory_flush: delegated?.memoryFlush ? JSON.stringify(delegated.memoryFlush) : null
  }
}
