import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import {
  knowledgeEnvelopeSchema,
  type KnowledgeEnvelope,
  type KnowledgeRecord,
  type KnowledgeScope
} from '../../../shared/knowledge/knowledge-record'
import type {
  KnowledgeAssertionDraft,
  KnowledgeRecordFence,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import { encodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import { validateKnowledgeCatalog, type KnowledgeCatalog } from './knowledge-catalog'

const managed = new Set([
  ...Object.keys(knowledgeEnvelopeSchema.shape),
  'lifecycle_change',
  'writtenByAgentId',
  'merged_from'
])

export function assertKnowledgeMetadata(metadata: Record<string, unknown> | undefined): void {
  for (const key of Object.keys(metadata ?? {})) {
    if (managed.has(key)) {
      throw new Error(`Knowledge metadata is service-managed or has a dedicated field: ${key}`)
    }
  }
}

export function knowledgeReferences(metadata: KnowledgeEnvelope): string[] {
  return [
    ...(metadata.dependencies ?? []),
    ...(metadata.entities ?? []),
    ...[metadata.owner, metadata.source_page, metadata.from, metadata.to].filter(
      (id): id is string => typeof id === 'string'
    )
  ]
}

export function assertNoMergedKnowledgeReferences(
  records: readonly KnowledgeRecord[],
  catalog: KnowledgeCatalog
): void {
  const merged = new Map(
    catalog.records
      .filter((record) => record.metadata.lifecycle === 'merged')
      .map((record) => [record.metadata.id, record.metadata.merged_into])
  )
  for (const record of records) {
    for (const id of knowledgeReferences(record.metadata)) {
      if (merged.has(id)) {
        throw new Error(
          `Knowledge reference ${id} is merged; use its survivor ${merged.get(id) ?? '(unavailable)'}`
        )
      }
    }
  }
}

export function fencedKnowledgeRecord(
  catalog: KnowledgeCatalog,
  fence: KnowledgeRecordFence,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>,
  allowWithdrawn = false
): KnowledgeRecord {
  const matches = catalog.records.filter((record) => record.metadata.id === fence.id)
  const record = matches.length === 1 ? matches[0] : undefined
  if (
    !record ||
    (!allowWithdrawn &&
      (guards.get(fence.id) === 'withdrawn' || record.metadata.lifecycle === 'withdrawn')) ||
    record.metadata.revision !== fence.expectedRevision ||
    !record.hash.startsWith(fence.expectedHash)
  ) {
    throw new Error(
      'Knowledge lifecycle target is unavailable or changed; inspect its revision and hash'
    )
  }
  return record
}

export function rewriteKnowledgeRecord(
  prior: KnowledgeRecord,
  metadata: KnowledgeEnvelope,
  body = prior.body
): KnowledgeRecord {
  const raw = encodeKnowledgeRecord(metadata, body)
  return { path: prior.path, metadata, body, raw, hash: knowledgeDigest(raw) }
}

export function knowledgeLifecycleRecord(
  prior: KnowledgeRecord,
  lifecycle: KnowledgeEnvelope['lifecycle'],
  agentId: string,
  requestId: string,
  reason: string,
  now: string
): KnowledgeRecord {
  return rewriteKnowledgeRecord(prior, {
    ...prior.metadata,
    lifecycle,
    revision: prior.metadata.revision + 1,
    updated_at: now,
    writtenByAgentId: agentId,
    lifecycle_change: { reason, at: now, actor: agentId, request_id: requestId }
  })
}

export function prepareKnowledgeAssertion(
  input: KnowledgeAssertionDraft,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  prior?: KnowledgeRecord,
  id: string = randomUUID()
): KnowledgeRecord {
  assertKnowledgeMetadata(input.metadata)
  if (prior && input.kind !== prior.metadata.kind) {
    throw new Error('Knowledge corrections must keep the assertion kind')
  }
  const { metadata: extras, body, ...fields } = input
  const metadata: KnowledgeEnvelope = {
    ...prior?.metadata,
    ...extras,
    ...fields,
    format: 'knowledge-record-v1',
    id,
    revision: 1,
    kind: input.kind,
    title: input.title ?? body?.slice(0, 200) ?? prior?.metadata.title ?? '',
    scope,
    lifecycle: 'active',
    recorded_at: now,
    updated_at: now,
    writtenByAgentId: agentId
  }
  for (const key of [
    'supersedes',
    'superseded_by',
    'lifecycle_change',
    'merged_into',
    'merged_from',
    'recall'
  ]) {
    delete metadata[key]
  }
  if (!metadata.evidence?.length) {
    throw new Error('Knowledge claims and relationships require retained evidence')
  }
  if (prior) {
    metadata.supersedes = prior.metadata.id
  }
  const path = `${prior ? posix.dirname(prior.path) : input.kind === 'claim' ? 'claims' : 'relationships'}/${metadata.id}.md`
  const text = body ?? prior?.body
  if (!text?.trim()) {
    throw new Error('New Knowledge assertions require body text')
  }
  const raw = encodeKnowledgeRecord(metadata, text)
  return { path, metadata, body: text, raw, hash: knowledgeDigest(raw) }
}

export function validateKnowledgeWrites(
  catalog: KnowledgeCatalog,
  records: readonly KnowledgeRecord[],
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>,
  ignoreWindows = false
): KnowledgeCatalog {
  assertNoMergedKnowledgeReferences(
    records.filter((record) => record.metadata.lifecycle === 'active'),
    catalog
  )
  const changed = new Set(records.map((record) => record.metadata.id))
  const validated = validateKnowledgeCatalog(
    {
      ...catalog,
      records: [...catalog.records.filter((record) => !changed.has(record.metadata.id)), ...records]
    },
    Date.parse(now),
    guards,
    ignoreWindows ? changed : undefined
  )
  for (const record of records.filter((item) => item.metadata.lifecycle === 'active')) {
    if (!validated.current.some((item) => item.metadata.id === record.metadata.id)) {
      throw new Error(
        `Invalid Knowledge mutation: ${
          validated.diagnostics
            .filter((issue) => issue.path === record.path)
            .map((issue) => issue.message)
            .join('; ') || 'record unavailable'
        }`
      )
    }
  }
  return validated
}

export function preparedKnowledgeRecords(
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  records: readonly KnowledgeRecord[]
): PreparedKnowledgePublication {
  if (!catalog.ontology) {
    throw new Error('Knowledge ontology is unavailable')
  }
  const original = new Map(catalog.records.map((record) => [record.metadata.id, record]))
  const prefix = scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`
  return {
    changes: records.map((record) => {
      const prior = original.get(record.metadata.id)
      return {
        path: `${prefix}/${record.path}`,
        beforeHash: prior?.hash ?? null,
        beforeBytesBase64: prior ? Buffer.from(prior.raw).toString('base64') : null,
        bytesBase64: Buffer.from(record.raw).toString('base64')
      }
    }),
    items: records.map((record) => ({
      id: record.metadata.id,
      revision: record.metadata.revision,
      hash: record.hash,
      ontologyFingerprint: catalog.ontology!.fingerprint
    })),
    guards: []
  }
}
