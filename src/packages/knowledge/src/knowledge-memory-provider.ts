import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import {
  agentMemoryReferenceSchema,
  type AgentMemoryReference
} from '../../../shared/agent-memory/agent-memory-provider'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeDigest } from './knowledge-record-codec'
import {
  searchKnowledgeKeywords,
  verifyKnowledgeKeywordProjection
} from './knowledge-keyword-index'

type MemoryQuery = Extract<
  KnowledgeQuery,
  { operation: 'memory_search' | 'memory_read' | 'memory_status' }
>
const cursorSchema = lazyZodSchema(() =>
  z.strictObject({
    reference: agentMemoryReferenceSchema,
    queryHash: z.string().regex(/^[a-f0-9]{64}$/),
    offset: z.number().int().min(1).max(500)
  })
)

export function queryKnowledgeMemory(
  query: MemoryQuery,
  catalog: KnowledgeCatalog,
  db: SyncDatabase,
  partitionKey: string,
  storeId: string,
  indexSnapshot: string
): unknown {
  const records = catalog.current.filter((record) => record.metadata.lifecycle === 'active')
  const ready = catalog.ontology !== null && catalog.diagnostics.length === 0
  if (query.operation === 'memory_status') {
    if (ready) {
      verifyKnowledgeKeywordProjection(db, partitionKey, records)
    }
    return { ready }
  }
  if (!ready) {
    throw new Error('Memory projection is not ready; resolve Knowledge validation issues first')
  }
  const reference = (record: KnowledgeRecord): AgentMemoryReference => ({
    providerId: 'knowledge',
    id: record.metadata.id,
    revision: record.metadata.revision,
    hash: record.hash,
    storeId,
    indexSnapshot
  })
  const resolve = (ref: AgentMemoryReference): KnowledgeRecord => {
    const record = records.find((entry) => entry.metadata.id === ref.id)
    if (
      !record ||
      ref.providerId !== 'knowledge' ||
      ref.storeId !== storeId ||
      ref.indexSnapshot !== indexSnapshot ||
      ref.revision !== record.metadata.revision ||
      ref.hash !== record.hash
    ) {
      throw new Error('Memory reference changed or is unavailable; search again')
    }
    return record
  }
  const attribution = (record: KnowledgeRecord) => ({
    title: record.metadata.title,
    origin: record.metadata.assertion_origin ?? null,
    attribution: record.metadata.attribution ?? null
  })
  if (query.operation === 'memory_read') {
    const record = resolve(query.reference)
    verifyKnowledgeKeywordProjection(db, partitionKey, records)
    const lines = record.body.split(/\r?\n/)
    if (query.startLine > lines.length) {
      throw new Error('Memory startLine exceeds the record line count')
    }
    const endLine = Math.min(lines.length, query.startLine + query.maxLines - 1)
    return {
      reference: reference(record),
      ...attribution(record),
      text: lines.slice(query.startLine - 1, endLine).join('\n'),
      startLine: query.startLine,
      endLine,
      totalLines: lines.length,
      nextLine: endLine < lines.length ? endLine + 1 : null,
      evidence: (catalog.evidence.get(record.path) ?? []).slice(0, 20)
    }
  }
  const queryHash = knowledgeDigest(JSON.stringify([query.query, query.minScore]))
  let offset = 0
  let anchor: KnowledgeRecord | undefined
  if (query.cursor) {
    if (!/^[A-Za-z0-9_-]+$/.test(query.cursor)) {
      throw new Error('Invalid memory cursor')
    }
    const cursor = cursorSchema.parse(
      JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'))
    )
    if (cursor.queryHash !== queryHash) {
      throw new Error('Memory search changed; restart paging')
    }
    anchor = resolve(cursor.reference)
    offset = cursor.offset
  }
  const matches = searchKnowledgeKeywords(db, partitionKey, records, {
    query: query.query,
    mode: 'default',
    offset
  }).filter((hit) => hit.score >= query.minScore)
  if (anchor && matches[offset - 1]?.record !== anchor) {
    throw new Error('Memory search order changed; restart paging')
  }
  const page = matches.slice(offset, offset + query.limit)
  const nextOffset = offset + page.length
  const last = page.at(-1)
  return {
    hits: page.map(({ record, score, snippet }) => ({
      reference: reference(record),
      ...attribution(record),
      score,
      snippet
    })),
    nextCursor:
      last && nextOffset < matches.length && nextOffset <= 500
        ? Buffer.from(
            JSON.stringify({ reference: reference(last.record), queryHash, offset: nextOffset })
          ).toString('base64url')
        : null,
    truncated: nextOffset < matches.length && nextOffset > 500
  }
}
