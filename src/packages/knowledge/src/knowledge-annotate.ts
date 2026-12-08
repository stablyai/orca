import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeAnnotationEvidence } from './knowledge-annotations'
import {
  fencedKnowledgeRecord,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'

const identity = (value: string) => value.normalize('NFKC').trim().toLowerCase()

export function prepareKnowledgeAnnotation(
  input: Extract<KnowledgeMutation, { operation: 'annotate' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  const prior = fencedKnowledgeRecord(catalog, input, guards, true)
  const annotations = input.annotations ?? {}
  const historical = prior.metadata.lifecycle !== 'active' || guards.has(prior.metadata.id)
  if (
    historical &&
    (Object.keys(annotations).some((key) => key !== 'record_class') ||
      input.entities !== undefined ||
      input.aliases ||
      input.addEvidence)
  ) {
    throw new Error('Only fixture classification may annotate historical Knowledge records')
  }
  const metadata = {
    ...prior.metadata,
    ...annotations,
    revision: prior.metadata.revision + 1,
    updated_at: now,
    writtenByAgentId: agentId
  }
  if (input.entities !== undefined) {
    if (metadata.kind !== 'claim') {
      throw new Error('Entity annotations require a claim')
    }
    metadata.entities = [...new Set(input.entities)]
  }
  if (input.aliases) {
    if (metadata.kind !== 'page' || !catalog.current.includes(prior)) {
      throw new Error('Alias annotations require a current page')
    }
    const removed = new Set(input.aliases.remove?.map(identity))
    const retained = new Map(
      (metadata.aliases ?? [])
        .filter((name) => !removed.has(identity(name)))
        .map((name) => [identity(name), name])
    )
    for (const name of input.aliases.add ?? []) {
      const key = identity(name)
      if (removed.has(key)) {
        throw new Error('Knowledge aliases cannot be both added and removed')
      }
      if (key !== identity(metadata.title) && !retained.has(key)) {
        if (
          /^[a-z][a-z0-9_-]*:\S+$/.test(key) &&
          catalog.current.some(
            (record) =>
              record.metadata.id !== metadata.id &&
              record.metadata.kind === 'page' &&
              catalog.types.get(record.path) === catalog.types.get(prior.path) &&
              record.metadata.aliases?.some((alias) => identity(alias) === key)
          )
        ) {
          throw new Error(
            'Knowledge identity alias belongs to another page; review a merge instead'
          )
        }
        retained.set(key, name)
      }
    }
    metadata.aliases = [...retained.values()]
    if (metadata.aliases.length > 100) {
      throw new Error('Knowledge pages permit at most 100 aliases')
    }
  }
  const extra = [...(input.addEvidence ?? []), ...knowledgeAnnotationEvidence(metadata)]
  if (extra.length) {
    metadata.evidence = [
      ...new Map(
        [...(metadata.evidence ?? []), ...extra].map((evidence) => [
          JSON.stringify(evidence),
          evidence
        ])
      ).values()
    ]
  }
  const record = rewriteKnowledgeRecord(prior, metadata)
  validateKnowledgeWrites(catalog, [record], now, guards, true)
  return preparedKnowledgeRecords(catalog, scope, [record])
}
