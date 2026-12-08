import type SyncDatabase from '../../../main/sqlite/sync-database'
import {
  knowledgeMemoryContextInputSchema,
  knowledgeMemoryContextSchema,
  type KnowledgeMemoryContextInput
} from '../../../shared/knowledge/knowledge-memory-context'
import type { KnowledgeCatalog } from './knowledge-catalog'
import type { KnowledgeStoreAccess } from './knowledge-store'
import { knowledgeStandingIndex } from './knowledge-standing-index'
import { cachedKnowledgeStandingIndex } from './knowledge-standing-index-cache'
import { knowledgeAutomaticRecall } from './knowledge-recall'

export function projectKnowledgeMemoryContext(
  db: SyncDatabase,
  catalog: KnowledgeCatalog,
  input: KnowledgeMemoryContextInput,
  access: KnowledgeStoreAccess,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
) {
  const value = knowledgeMemoryContextInputSchema.parse(input)
  const privateAccess = access.scope.visibility === 'private'
  const index =
    value.includeIndex && privateAccess && catalog.ontology
      ? value.contextKey
        ? cachedKnowledgeStandingIndex(
            db,
            catalog,
            access.scope,
            value.contextKey,
            value.at,
            guards,
            value.inheritIndexContextKey
          )
        : knowledgeStandingIndex(catalog, value.at, guards)
      : ''
  return knowledgeMemoryContextSchema.parse({
    available: catalog.ontology !== null,
    writesEnabled: access.writesEnabled,
    privateAccess,
    index,
    recalls: privateAccess
      ? knowledgeAutomaticRecall(catalog, value.message, value.projectKeys, value.recallLimit)
      : []
  })
}
