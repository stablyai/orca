import type { KnowledgeListRow } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'

export function knowledgeListRow(
  record: KnowledgeRecord,
  catalog: KnowledgeCatalog
): KnowledgeListRow {
  return {
    id: record.metadata.id,
    revision: record.metadata.revision,
    hash: record.hash.slice(0, 16),
    path: record.path,
    kind: record.metadata.kind,
    title: record.metadata.title,
    type: catalog.types.get(record.path) ?? '',
    lifecycle: record.metadata.lifecycle,
    ...(record.metadata.from ? { from: record.metadata.from } : {}),
    ...(record.metadata.to ? { to: record.metadata.to } : {})
  }
}
