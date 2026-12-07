import { parseKnowledgeMemoryFlush } from '../../../../../shared/knowledge/knowledge-memory-flush'
import { readProvenRemoteKnowledgeDelegation } from './remote-knowledge-authority'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchCreator } from '../dispatch-depth'
import {
  continueKnowledgeDelegation,
  parseKnowledgeDelegation
} from '../../../../../shared/knowledge/knowledge-delegation'

export function remotePlacementKnowledge(
  db: OrchestrationDb,
  params: {
    runId: string
    creator: DispatchCreator
    retryOf?: string
    retriesAttemptHere?: boolean
    replay?: { knowledge_audience?: string | null }
  }
): string | null {
  const parentId = db.resolveCreatorDispatchId(params.creator)
  const parent = parentId ? db.getDispatchContextById(parentId) : undefined
  const source = parentId
    ? parseKnowledgeDelegation(parent?.knowledge_audience)
    : (params.creator.knowledgeAudience ?? null)
  const memoryFlush =
    parseKnowledgeMemoryFlush(parent?.knowledge_memory_flush) ?? params.creator.knowledgeMemoryFlush
  const incoming =
    source && memoryFlush ? { ...source, memoryFlush: source.memoryFlush ?? memoryFlush } : source
  const earlier = params.replay
    ? parseKnowledgeDelegation(params.replay.knowledge_audience)
    : params.retryOf
      ? params.retriesAttemptHere
        ? parseKnowledgeDelegation(db.getDispatchContextById(params.retryOf)?.knowledge_audience)
        : readProvenRemoteKnowledgeDelegation(db, params.retryOf, params.runId)
      : null
  const value =
    params.replay || params.retryOf ? continueKnowledgeDelegation(earlier, incoming) : incoming
  return value ? JSON.stringify(value) : null
}
