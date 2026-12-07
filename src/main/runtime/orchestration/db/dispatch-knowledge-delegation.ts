import {
  continueKnowledgeDelegation,
  knowledgeDelegationSchema,
  parseKnowledgeDelegation
} from '../../../../shared/knowledge/knowledge-delegation'
import {
  knowledgeMemoryFlushSchema,
  parseKnowledgeMemoryFlush
} from '../../../../shared/knowledge/knowledge-memory-flush'
import { parseKnowledgeFederatedOrigin } from '../../../../shared/knowledge/knowledge-federated-origin'
import type { DispatchCreator } from './dispatch-depth'
import type { DispatchKnowledgeSnapshot } from './dispatch-knowledge-snapshot'

function memoryFlush(source: DispatchKnowledgeSnapshot | null | undefined) {
  return (
    parseKnowledgeMemoryFlush(source?.knowledge_memory_flush) ??
    parseKnowledgeDelegation(source?.knowledge_audience)?.memoryFlush ??
    parseKnowledgeFederatedOrigin(source?.knowledge_federated_origin)?.delegation.memoryFlush ??
    null
  )
}

export function dispatchKnowledgeStamp(params: {
  creator: DispatchCreator
  parent: DispatchKnowledgeSnapshot | null
  previous?: DispatchKnowledgeSnapshot
  continues: boolean
}) {
  const { creator, parent, previous, continues } = params
  const creatorAudience = creator.knowledgeAudience
    ? knowledgeDelegationSchema.parse(creator.knowledgeAudience)
    : null
  const flush =
    memoryFlush(previous) ??
    memoryFlush(parent) ??
    (creator.knowledgeMemoryFlush
      ? knowledgeMemoryFlushSchema.parse(creator.knowledgeMemoryFlush)
      : null)
  const incomingOrigin = parseKnowledgeFederatedOrigin(parent?.knowledge_federated_origin)
  let origin = incomingOrigin
  if (continues) {
    origin = parseKnowledgeFederatedOrigin(previous?.knowledge_federated_origin)
    if (origin) {
      if (incomingOrigin) {
        const { delegation: _prior, ...priorIdentity } = origin
        const { delegation: _next, ...nextIdentity } = incomingOrigin
        if (JSON.stringify(priorIdentity) !== JSON.stringify(nextIdentity)) {
          throw new Error(
            'Knowledge federated origin changed; start a fresh helper rather than reusing this worker'
          )
        }
      }
      const delegation = continueKnowledgeDelegation(
        origin.delegation,
        incomingOrigin?.delegation ?? creatorAudience
      )
      origin = delegation ? { ...origin, delegation } : null
    }
  }
  const incoming = parent ? parseKnowledgeDelegation(parent.knowledge_audience) : creatorAudience
  const delegation = origin
    ? null
    : continues
      ? continueKnowledgeDelegation(
          parseKnowledgeDelegation(previous?.knowledge_audience),
          incoming
        )
      : incoming
  return {
    knowledgeAudience: delegation
      ? JSON.stringify({
          ...delegation,
          ...(flush ? { memoryFlush: delegation.memoryFlush ?? flush } : {})
        })
      : null,
    knowledgeMemoryFlush: flush ? JSON.stringify(flush) : null,
    knowledgeFederatedOrigin: origin ? JSON.stringify(origin) : null
  }
}

export type DispatchKnowledgeStamp = ReturnType<typeof dispatchKnowledgeStamp>
