import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeLinkGraph } from './knowledge-markdown-links'
import { effectiveKnowledgeRecord, knowledgeRecordRedirects } from './knowledge-record-redirects'

export function connectedKnowledgeRecords(
  input: Extract<KnowledgeQuery, { operation: 'connections' }>,
  catalog: KnowledgeCatalog,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): KnowledgeRecord[] {
  const redirects = knowledgeRecordRedirects(catalog, guards)
  const selected =
    catalog.current.find((record) => record.metadata.id === input.id) ?? redirects.get(input.id)
  if (!selected) {
    throw new Error('Knowledge connection target is unavailable in this partition')
  }
  const id = selected.metadata.id
  const graph = knowledgeLinkGraph(catalog, guards)
  const targets = new Set(graph.links.get(id)?.flatMap((link) => (link.id ? [link.id] : [])))
  return catalog.current
    .map((record) => effectiveKnowledgeRecord(record, redirects))
    .filter((record) => {
      const metadata = record.metadata
      switch (input.direction) {
        case 'incoming':
          return metadata.kind === 'relationship' && metadata.to === id
        case 'outgoing':
          return metadata.kind === 'relationship' && metadata.from === id
        case 'dependents':
          return Boolean(metadata.dependencies?.includes(id))
        case 'claims':
          return (
            metadata.kind === 'claim' &&
            Boolean(metadata.entities?.includes(id) || metadata.owner === id)
          )
        case 'links':
          return targets.has(metadata.id)
        case 'backlinks':
          return Boolean(graph.links.get(metadata.id)?.some((link) => link.id === id))
      }
    })
    .sort((a, b) => a.metadata.id.localeCompare(b.metadata.id))
}
