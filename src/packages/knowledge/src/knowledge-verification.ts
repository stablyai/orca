import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeLinkGraph } from './knowledge-markdown-links'
import { verifyKnowledgeKeywordProjection } from './knowledge-keyword-index'
import { knowledgeRecordDate } from './knowledge-temporal'
import { knowledgeDigest } from './knowledge-record-codec'

export function verifyKnowledgeRecords(
  query: Extract<KnowledgeQuery, { operation: 'verify' }>,
  catalog: KnowledgeCatalog,
  db: SyncDatabase,
  partitionKey: string,
  catalogSnapshot: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
) {
  const indexed = verifyKnowledgeKeywordProjection(db, partitionKey, catalog.current)
  const snapshot = knowledgeDigest(
    JSON.stringify({
      catalogSnapshot,
      records: catalog.records.map((record) => [record.path, record.hash]).sort(),
      diagnostics: catalog.diagnostics,
      expectations: query.records
    })
  )
  if (query.snapshot && query.snapshot !== snapshot) {
    throw new Error('Knowledge verification snapshot changed; restart paging')
  }
  const current = new Map(catalog.current.map((record) => [record.metadata.id, record]))
  const graph = knowledgeLinkGraph(catalog, guards)
  const problems: { id: string; code: string }[] = []
  for (const expected of query.records) {
    const codes = new Set<string>()
    const matches = catalog.records.filter((record) => record.metadata.id === expected.id)
    const record = matches.length === 1 ? matches[0] : undefined
    if (!record) {
      problems.push({ id: expected.id, code: 'unavailable' })
      continue
    }
    if (!current.has(expected.id)) {
      codes.add('not-current')
    }
    for (const diagnostic of catalog.diagnostics) {
      if (diagnostic.path === record.path) {
        codes.add(diagnostic.code)
      }
    }
    if (expected.expectedHash && !record.hash.startsWith(expected.expectedHash)) {
      codes.add('hash-mismatch')
    }
    if (
      expected.expectedRevision !== undefined &&
      record.metadata.revision !== expected.expectedRevision
    ) {
      codes.add('revision-mismatch')
    }
    for (const field of [
      'owner',
      'due_at',
      'occurred_at',
      'source_page',
      'from',
      'to',
      'label'
    ] as const) {
      const actual =
        field === 'occurred_at' ? knowledgeRecordDate(record, field) : record.metadata[field]
      if (Object.hasOwn(expected, field) && (actual ?? null) !== expected[field]) {
        codes.add(`${field}-mismatch`)
      }
    }
    for (const [field, ids] of [
      ['entities', expected.expectedEntities],
      ['dependencies', expected.expectedDependencies]
    ] as const) {
      if (ids?.some((id) => !current.has(id) || !record.metadata[field]?.includes(id))) {
        codes.add(`missing-expected-${field}`)
      }
    }
    const links = graph.links.get(expected.id) ?? []
    for (const link of expected.expectedLinks ?? []) {
      if (
        !links.some(
          (actual) =>
            actual.status === 'resolved' &&
            actual.id === link.id &&
            (link.href === undefined || actual.href === link.href)
        )
      ) {
        codes.add('missing-expected-link')
      }
    }
    if (current.has(expected.id) && indexed.get(expected.id) !== record.hash) {
      codes.add('index-mismatch')
    }
    problems.push(...[...codes].map((code) => ({ id: expected.id, code })))
  }
  const failed = new Set(problems.map((problem) => problem.id)).size
  return {
    checked: query.records.length,
    passed: query.records.length - failed,
    failed,
    problems: problems.slice(query.offset, query.offset + query.limit),
    totalProblems: problems.length,
    nextOffset: query.offset + query.limit < problems.length ? query.offset + query.limit : null,
    snapshot,
    index: 'ready',
    coverage: { complete: catalog.diagnostics.length === 0 },
    message:
      'Structural verification only: current eligibility, references, retained evidence, supplied expectations and keyword indexing. Does not verify truth, attribution, source completeness or repository commands.'
  }
}
