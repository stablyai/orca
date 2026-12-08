import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'

export function knowledgeRecordRedirects(
  catalog: KnowledgeCatalog,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): Map<string, KnowledgeRecord> {
  const current = new Map(catalog.current.map((record) => [record.metadata.id, record]))
  const merged = new Map(
    catalog.records
      .filter(
        (record) =>
          record.metadata.kind === 'page' &&
          record.metadata.lifecycle === 'merged' &&
          !guards.has(record.metadata.id) &&
          !catalog.duplicateIds.has(record.metadata.id) &&
          !catalog.invalidEvidenceIds.has(record.metadata.id) &&
          !catalog.diagnostics.some(
            (issue) => issue.path === record.path && issue.code === 'invalid-record'
          )
      )
      .map((record) => [record.metadata.id, record])
  )
  const redirects = new Map<string, KnowledgeRecord>()
  for (const [id, record] of merged) {
    let target = record
    const seen = new Set([id])
    for (let depth = 0; depth < 8; depth++) {
      const next = target.metadata.merged_into
      if (!next || seen.has(next) || guards.get(next) === 'withdrawn') {
        break
      }
      seen.add(next)
      const live = current.get(next)
      if (live) {
        if (
          live.metadata.kind === 'page' &&
          catalog.types.get(record.path) === catalog.types.get(live.path)
        ) {
          redirects.set(id, live)
        }
        break
      }
      const intermediate = merged.get(next)
      if (
        !intermediate ||
        catalog.types.get(intermediate.path) !== catalog.types.get(record.path)
      ) {
        break
      }
      target = intermediate
    }
  }
  return redirects
}

export function effectiveKnowledgeRecord(
  record: KnowledgeRecord,
  redirects: ReadonlyMap<string, KnowledgeRecord>
): KnowledgeRecord {
  const resolve = (id: string) => redirects.get(id)?.metadata.id ?? id
  const metadata = { ...record.metadata }
  for (const key of ['dependencies', 'entities'] as const) {
    const ids = metadata[key]
    if (ids) {
      metadata[key] = [...new Set(ids.map(resolve))]
    }
  }
  for (const key of ['owner', 'source_page', 'from', 'to'] as const) {
    const id = metadata[key]
    if (id) {
      metadata[key] = resolve(id)
    }
  }
  return { ...record, metadata }
}
