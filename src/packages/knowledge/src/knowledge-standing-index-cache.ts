import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeStandingIndex } from './knowledge-standing-index'

export function cachedKnowledgeStandingIndex(
  db: SyncDatabase,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  contextKey: string,
  at: number,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>,
  inheritContextKey?: string
): string {
  if (scope.visibility !== 'private') {
    return ''
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS knowledge_memory_indexes (scope TEXT NOT NULL, context_key TEXT NOT NULL, cutoff INTEGER NOT NULL, index_text TEXT NOT NULL, PRIMARY KEY(scope,context_key))'
  )
  const lookup = db.prepare(
    'SELECT cutoff,index_text FROM knowledge_memory_indexes WHERE scope=? AND context_key=?'
  )
  let retained = lookup.get('private', contextKey)
  if (!retained) {
    const inherited = inheritContextKey ? lookup.get('private', inheritContextKey) : undefined
    if (
      inherited &&
      (typeof inherited.index_text !== 'string' || inherited.index_text.length > 4000)
    ) {
      throw new Error('Knowledge standing index inheritance is inconsistent')
    }
    const index = inherited?.index_text ?? knowledgeStandingIndex(catalog, at, guards)
    db.prepare(
      'INSERT OR IGNORE INTO knowledge_memory_indexes(scope,context_key,cutoff,index_text) VALUES (?,?,?,?)'
    ).run('private', contextKey, at, index)
    retained = lookup.get('private', contextKey)
  }
  if (
    !retained ||
    typeof retained.cutoff !== 'number' ||
    !Number.isSafeInteger(retained.cutoff) ||
    retained.cutoff < 0 ||
    retained.cutoff > at ||
    typeof retained.index_text !== 'string' ||
    retained.index_text.length > 4000
  ) {
    throw new Error('Knowledge standing index context is inconsistent')
  }
  return retained.index_text
}
