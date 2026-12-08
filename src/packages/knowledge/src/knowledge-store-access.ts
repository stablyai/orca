import type { KnowledgeMemoryFlush } from '../../../shared/knowledge/knowledge-memory-flush'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'

export type KnowledgeStoreAccess = {
  agentId: string
  memoryFlush?: KnowledgeMemoryFlush
  scope: KnowledgeScope
  writesEnabled: boolean
  assertCurrent: () => void
}
