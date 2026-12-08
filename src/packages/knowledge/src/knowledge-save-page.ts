import type { PreparedKnowledgePublication } from '../../../shared/knowledge/knowledge-mutation'
import { randomUUID } from 'node:crypto'
import {
  knowledgeSavePageSchema,
  type KnowledgeSavePageInput
} from '../../../shared/knowledge/knowledge-save'
import type {
  KnowledgeScope,
  KnowledgeEnvelope,
  KnowledgeRecord
} from '../../../shared/knowledge/knowledge-record'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import { encodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import {
  assertKnowledgeMetadata,
  assertNoMergedKnowledgeReferences
} from './knowledge-record-write'
import { validateKnowledgeCatalog, type KnowledgeCatalog } from './knowledge-catalog'

function slug(title: string): string {
  return (
    title
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'page'
  )
}

export function draftKnowledgePage(
  value: KnowledgeSavePageInput,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  id: string = randomUUID()
): KnowledgeRecord & {
  change: KnowledgePublication['changes'][number]
} {
  const input = knowledgeSavePageSchema.parse(value)
  if (!catalog.ontology || input.expectedOntologyFingerprint !== catalog.ontology.fingerprint) {
    throw new Error('Knowledge ontology changed; read its current fingerprint before saving')
  }
  const prior = input.id
    ? catalog.records.find((record) => record.metadata.id === input.id)
    : undefined
  if (input.id && (!prior || catalog.duplicateIds.has(input.id))) {
    throw new Error('Knowledge page identity is missing or ambiguous')
  }
  if (prior && (prior.metadata.kind !== 'page' || !catalog.current.includes(prior))) {
    throw new Error('Only a current Knowledge page can be edited')
  }
  if (
    prior &&
    (input.expectedRevision !== prior.metadata.revision ||
      !input.expectedHash ||
      !prior.hash.startsWith(input.expectedHash))
  ) {
    throw new Error('Stale Knowledge page revision or hash; read the page again')
  }
  if (!prior && (input.expectedRevision !== undefined || input.expectedHash !== undefined)) {
    throw new Error('New Knowledge pages cannot supply an existing-record fence')
  }
  assertKnowledgeMetadata(input.metadata)
  const title = input.title ?? prior?.metadata.title
  const type = input.type ?? (prior ? catalog.types.get(prior.path) : undefined)
  const definition = catalog.ontology.definitions.find(
    (item) => item.name === type && item.kind === 'page'
  )
  if (!title || !definition) {
    throw new Error('New Knowledge pages require a title and declared page type')
  }
  const metadata: KnowledgeEnvelope = {
    ...prior?.metadata,
    ...input.metadata,
    format: 'knowledge-record-v1',
    id: prior?.metadata.id ?? id,
    revision: (prior?.metadata.revision ?? 0) + 1,
    kind: 'page',
    title,
    type: definition.name,
    scope,
    lifecycle: 'active',
    recorded_at: prior?.metadata.recorded_at ?? now,
    updated_at: now,
    writtenByAgentId: agentId
  }
  for (const key of ['fields', 'aliases', 'tags', 'dependencies', 'evidence'] as const) {
    if (input[key] !== undefined) {
      Object.assign(metadata, { [key]: input[key] })
    }
  }
  let path = prior?.path ?? `${definition.directory}${slug(title)}.md`
  if (!prior && catalog.records.some((record) => record.path === path)) {
    path = `${definition.directory}${slug(title)}-${metadata.id.slice(0, 8)}.md`
  }
  const body = input.body ?? prior?.body ?? ''
  const raw = encodeKnowledgeRecord(metadata, body)
  const proposed = { path, metadata, body, raw, hash: knowledgeDigest(raw) }
  return {
    ...proposed,
    change: {
      path: `${scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`}/${path}`,
      beforeHash: prior?.hash ?? null,
      beforeBytesBase64: prior ? Buffer.from(prior.raw).toString('base64') : null,
      bytesBase64: Buffer.from(raw).toString('base64')
    }
  }
}

export function prepareKnowledgePage(
  value: KnowledgeSavePageInput,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
) {
  const proposed = draftKnowledgePage(value, catalog, scope, agentId, now)
  const { path, metadata } = proposed
  const prior = catalog.records.find((record) => record.metadata.id === metadata.id)
  assertNoMergedKnowledgeReferences([proposed], catalog)
  const validation = validateKnowledgeCatalog(
    { ...catalog, records: [...catalog.records.filter((record) => record !== prior), proposed] },
    Date.parse(now),
    guards
  )
  if (!validation.current.some((record) => record.metadata.id === metadata.id)) {
    throw new Error(
      `Invalid Knowledge page: ${validation.diagnostics
        .filter((issue) => issue.path === path)
        .map((issue) => issue.message)
        .join('; ')}`
    )
  }
  return proposed
}

export function prepareKnowledgePagePublication(
  input: KnowledgeSavePageInput,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  const prepared = prepareKnowledgePage(input, catalog, scope, agentId, now, guards)
  return {
    changes: [prepared.change],
    items: [
      {
        id: prepared.metadata.id,
        revision: prepared.metadata.revision,
        hash: knowledgeDigest(Buffer.from(prepared.change.bytesBase64, 'base64')),
        ontologyFingerprint: catalog.ontology!.fingerprint
      }
    ],
    guards: []
  }
}
