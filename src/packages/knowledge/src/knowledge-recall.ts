import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import {
  knowledgeRecallSchema,
  approvedKnowledgeRecall
} from '../../../shared/knowledge/knowledge-recall'
import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeCatalog } from './knowledge-catalog'
import {
  fencedKnowledgeRecord,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'

export function prepareKnowledgeRecall(
  input: Extract<KnowledgeMutation, { operation: 'recall' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  if (scope.visibility !== 'private') {
    throw new Error('Recall approval requires private read-and-save authority')
  }
  const prior = fencedKnowledgeRecord(catalog, input, guards)
  if (!catalog.current.includes(prior)) {
    throw new Error('Only a current Knowledge record can have recall approval changed')
  }
  if (
    input.set &&
    prior.metadata.kind === 'claim' &&
    prior.metadata.assertion_origin !== 'user_belief'
  ) {
    throw new Error('Source and agent-inference claims cannot be approved for automatic recall')
  }
  const metadata = {
    ...prior.metadata,
    revision: prior.metadata.revision + 1,
    updated_at: now,
    writtenByAgentId: agentId
  }
  if (input.clear) {
    delete metadata.recall
  } else {
    metadata.recall = knowledgeRecallSchema.parse({
      ...input.set,
      approved_by: 'owner-private',
      approved_at: now
    })
  }
  const record = rewriteKnowledgeRecord(prior, metadata)
  validateKnowledgeWrites(catalog, [record], now, guards)
  return preparedKnowledgeRecords(catalog, scope, [record])
}

function normalized(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function knowledgeAutomaticRecall(
  catalog: KnowledgeCatalog,
  text: string,
  projectKeys: readonly string[],
  limit = 48
): { id: string; summary: string; importance: number }[] {
  const message = normalized(text)
  const projects = new Set(projectKeys)
  return catalog.current
    .flatMap((record) => {
      const recall = approvedKnowledgeRecall(record)
      if (!recall) {
        return []
      }
      const matchesProject = recall.projects.some((key) => projects.has(key))
      const matchesTrigger = recall.triggers.some((trigger) => {
        const phrase = normalized(trigger).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(`(^|[^\\p{L}\\p{N}])${phrase}($|[^\\p{L}\\p{N}])`, 'u').test(message)
      })
      return matchesProject || matchesTrigger
        ? [{ id: record.metadata.id, summary: recall.summary, importance: recall.importance }]
        : []
    })
    .sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id))
    .slice(0, limit)
}
