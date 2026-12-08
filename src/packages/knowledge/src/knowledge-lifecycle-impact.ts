import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import { knowledgeReferences } from './knowledge-record-write'

export function knowledgeDependentIds(
  records: readonly KnowledgeRecord[],
  targets: readonly string[]
): Set<string> {
  const roots = new Set(targets)
  const merged = new Map(
    records
      .filter((record) => record.metadata.lifecycle === 'merged')
      .map((record) => [record.metadata.id, record.metadata.merged_into])
  )
  const resolve = (id: string) => {
    const seen = new Set<string>()
    while (!roots.has(id) && merged.has(id) && !seen.has(id)) {
      seen.add(id)
      id = merged.get(id) ?? id
    }
    return id
  }
  const reverse = new Map<string, Set<string>>()
  for (const record of records.filter((item) => item.metadata.lifecycle === 'active')) {
    for (const reference of knowledgeReferences(record.metadata)) {
      const id = resolve(reference)
      const dependents = reverse.get(id) ?? new Set<string>()
      dependents.add(record.metadata.id)
      reverse.set(id, dependents)
    }
  }
  const affected = new Set(roots)
  const queue = [...roots]
  for (let index = 0; index < queue.length; index++) {
    for (const id of reverse.get(queue[index]!) ?? []) {
      if (!affected.has(id)) {
        affected.add(id)
        queue.push(id)
      }
    }
  }
  return affected
}

export function knowledgeLifecycleImpact(
  records: readonly KnowledgeRecord[],
  targets: readonly string[]
): Exclude<NonNullable<KnowledgePublication['impact']>, unknown[]> {
  const roots = new Set(targets)
  const affected = knowledgeDependentIds(records, targets)
  const dependents = records.filter(
    (record) => !roots.has(record.metadata.id) && affected.has(record.metadata.id)
  )
  return {
    total: dependents.length,
    truncated: dependents.length > 100,
    items: dependents.slice(0, 100).map((record) => ({
      id: record.metadata.id,
      title: record.metadata.title.slice(0, 200),
      kind: record.metadata.kind,
      direct: knowledgeReferences(record.metadata).some((id) => roots.has(id))
    }))
  }
}
