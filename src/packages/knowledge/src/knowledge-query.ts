import type SyncDatabase from '../../../main/sqlite/sync-database'
import {
  knowledgeQuerySchema,
  type KnowledgeQuery
} from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeManifest } from '../../../shared/knowledge/knowledge-publication'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { expandKnowledgeTypes } from './knowledge-ontology'
import { knowledgeDigest } from './knowledge-record-codec'
import { knowledgeRecordRedirects, effectiveKnowledgeRecord } from './knowledge-record-redirects'
import { searchKnowledgeKeywords } from './knowledge-keyword-index'
import { connectedKnowledgeRecords } from './knowledge-connections'
import { knowledgeListRow as row } from './knowledge-query-row'
import { queryKnowledgeTimeline } from './knowledge-timeline'
import { knowledgeTemporalPredicate } from './knowledge-temporal'
import { verifyKnowledgeRecords } from './knowledge-verification'
import { queryKnowledgeMemory } from './knowledge-memory-provider'

export function knowledgeQueryIncludesInactive(query: KnowledgeQuery): boolean {
  return query.operation === 'timeline'
    ? query.eligibility === 'include_inactive'
    : (query.operation === 'grep' || query.operation === 'records') &&
        query.lifecycle !== undefined &&
        query.lifecycle !== 'active'
}

function identity(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
}

function queryCatalog(
  value: KnowledgeQuery,
  catalog: KnowledgeCatalog,
  manifest: KnowledgeManifest,
  db: SyncDatabase,
  partitionKey: string,
  writesEnabled: boolean,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): unknown {
  const query = knowledgeQuerySchema.parse(value)
  const snapshot = knowledgeDigest(
    JSON.stringify({
      manifest,
      partitionKey,
      records: catalog.current.map((record) => [record.path, record.hash]).sort(),
      ontology: catalog.ontology?.fingerprint
    })
  )
  const redirects = knowledgeRecordRedirects(catalog, guards)
  const coverage = { complete: catalog.diagnostics.length === 0 }
  if (
    query.operation === 'evidence_read' ||
    query.operation === 'attachment' ||
    query.operation === 'source_check'
  ) {
    throw new Error('Knowledge evidence must be read through the authorized store')
  }
  if (
    query.operation === 'memory_search' ||
    query.operation === 'memory_read' ||
    query.operation === 'memory_status'
  ) {
    return queryKnowledgeMemory(query, catalog, db, partitionKey, manifest.vaultId, snapshot)
  }
  if (query.operation === 'verify') {
    return verifyKnowledgeRecords(query, catalog, db, partitionKey, snapshot, guards)
  }
  if (query.operation === 'status') {
    return {
      available: catalog.ontology !== null,
      writesEnabled,
      vaultId: manifest.vaultId,
      ontologyFingerprint: catalog.ontology?.fingerprint ?? null,
      counts: {
        pages: catalog.current.filter((record) => record.metadata.kind === 'page').length,
        claims: catalog.current.filter((record) => record.metadata.kind === 'claim').length,
        relationships: catalog.current.filter((record) => record.metadata.kind === 'relationship')
          .length
      },
      diagnostics: catalog.diagnostics.slice(0, 1000),
      diagnosticsTruncated: catalog.diagnostics.length > 1000,
      coverage,
      snapshot
    }
  }
  if (query.operation === 'ontology') {
    return {
      ontology: catalog.ontology,
      diagnostics: catalog.diagnostics
        .filter((issue) => issue.code.includes('ontology'))
        .slice(0, 1000),
      snapshot
    }
  }
  if (query.operation === 'lookup') {
    const exact = identity(query.query)
    const matched = catalog.records
      .filter(
        (record) =>
          record.metadata.id === query.query ||
          [record.metadata.title, ...(record.metadata.aliases ?? [])].some(
            (name) => identity(name) === exact
          )
      )
      .flatMap((record) => {
        const target = catalog.current.includes(record) ? record : redirects.get(record.metadata.id)
        return target ? [target] : []
      })
    const matches = [...new Map(matched.map((record) => [record.metadata.id, record])).values()]
    return {
      state: matches.length === 0 ? 'missing' : matches.length === 1 ? 'found' : 'ambiguous',
      records: matches.slice(0, 50).map((record) => row(record, catalog)),
      total: matches.length,
      coverage,
      snapshot
    }
  }
  if (query.operation === 'record') {
    const selected =
      catalog.current.find((record) => record.metadata.id === query.id) ?? redirects.get(query.id)
    const record = selected ? effectiveKnowledgeRecord(selected, redirects) : undefined
    if (!record) {
      throw new Error('Knowledge record is unavailable in this partition')
    }
    if (query.offset > 0 && !query.expectedHash) {
      throw new Error('Knowledge record paging requires the observed hash')
    }
    if (query.expectedHash && !record.hash.startsWith(query.expectedHash)) {
      throw new Error('Knowledge record changed; restart reading from its new hash')
    }
    return {
      ...(record.metadata.id !== query.id ? { redirectedFrom: query.id } : {}),
      record: {
        ...row(record, catalog),
        hash: record.hash,
        metadata: record.metadata,
        body: record.body.slice(query.offset, query.offset + query.maxChars),
        evidence: (catalog.evidence.get(record.path) ?? []).slice(0, 20)
      },
      offset: query.offset,
      nextOffset:
        query.offset + query.maxChars < record.body.length ? query.offset + query.maxChars : null,
      coverage,
      snapshot
    }
  }
  if (query.operation === 'timeline') {
    return queryKnowledgeTimeline(query, catalog, db, partitionKey, snapshot, guards)
  }
  if (query.snapshot && query.snapshot !== snapshot) {
    throw new Error('Knowledge catalog snapshot changed; restart paging')
  }
  if (query.operation === 'connections') {
    const matches = connectedKnowledgeRecords(query, catalog, guards)
    return {
      records: matches
        .slice(query.offset, query.offset + query.limit)
        .map((record) => row(record, catalog)),
      total: matches.length,
      nextOffset: query.offset + query.limit < matches.length ? query.offset + query.limit : null,
      coverage,
      snapshot
    }
  }
  const expanded =
    query.type && catalog.ontology ? expandKnowledgeTypes(catalog.ontology, query.type) : null
  const dateMatches = knowledgeTemporalPredicate(query)
  const filtered = catalog.current.filter(
    (record) =>
      (!query.kind || record.metadata.kind === query.kind) &&
      (!expanded || expanded.has(catalog.types.get(record.path) ?? '')) &&
      (!query.tag || record.metadata.tags?.includes(query.tag)) &&
      (!query.assertionOrigin || record.metadata.assertion_origin === query.assertionOrigin) &&
      (query.lifecycle === 'all' || record.metadata.lifecycle === (query.lifecycle ?? 'active')) &&
      dateMatches(record)
  )
  if (query.operation === 'grep') {
    const matches = searchKnowledgeKeywords(db, partitionKey, filtered, query)
    return {
      records: matches
        .slice(query.offset, query.offset + query.limit)
        .map(({ record, score, snippet, matchLocated }) => ({
          ...row(record, catalog),
          score,
          snippet,
          matchLocated
        })),
      total: matches.length,
      nextOffset: query.offset + query.limit < matches.length ? query.offset + query.limit : null,
      coverage,
      snapshot,
      index: { state: 'ready' }
    }
  }
  const text = query.query?.normalize('NFC').toLowerCase()
  const matches = filtered
    .filter(
      (record) =>
        !text ||
        [record.metadata.id, record.metadata.title, ...(record.metadata.aliases ?? [])].some(
          (name) => name.normalize('NFC').toLowerCase().includes(text)
        )
    )
    .sort(
      (a, b) =>
        b.metadata.updated_at.localeCompare(a.metadata.updated_at) ||
        a.metadata.id.localeCompare(b.metadata.id)
    )
  return {
    records: matches
      .slice(query.offset, query.offset + query.limit)
      .map((record) => row(record, catalog)),
    total: matches.length,
    nextOffset: query.offset + query.limit < matches.length ? query.offset + query.limit : null,
    coverage,
    snapshot
  }
}

export function queryKnowledgeCatalog(
  value: KnowledgeQuery,
  catalog: KnowledgeCatalog,
  manifest: KnowledgeManifest,
  db: SyncDatabase,
  partitionKey: string,
  writesEnabled: boolean,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): unknown {
  return boundedKnowledgeResponse(
    queryCatalog(value, catalog, manifest, db, partitionKey, writesEnabled, guards)
  )
}

export function boundedKnowledgeResponse(result: unknown): unknown {
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 24 * 1024) {
    throw new Error(
      'Knowledge response exceeds 24 KiB; use a smaller limit, maxChars or maxLines. No partial results were returned.'
    )
  }
  return result
}
