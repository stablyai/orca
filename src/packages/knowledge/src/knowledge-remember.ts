import {
  normalizedKnowledgeSubject,
  exactKnowledgeSubjects,
  knowledgeRememberSubjects,
  knowledgeEntityPages
} from './knowledge-subjects'
import { randomUUID } from 'node:crypto'
import type { KnowledgeRememberInput } from '../../../shared/knowledge/knowledge-remember'
import type {
  KnowledgeEnvelope,
  KnowledgeRecord,
  KnowledgeScope
} from '../../../shared/knowledge/knowledge-record'
import type { PreparedKnowledgePublication } from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import { encodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import { canonicalKnowledgeSource } from './knowledge-evidence'
import { validateKnowledgeCatalog, type KnowledgeCatalog } from './knowledge-catalog'

function duplicateKey(metadata: KnowledgeEnvelope, text: string): string {
  return JSON.stringify([
    normalizedKnowledgeSubject(text),
    metadata.claim_kind,
    [...(metadata.entities ?? [])].sort(),
    metadata.assertion_origin,
    metadata.occurred_at ?? null,
    metadata.due_at ?? null,
    metadata.owner ?? null
  ])
}

export function prepareKnowledgeRemember(
  input: KnowledgeRememberInput,
  requestId: string,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  if (!catalog.ontology) {
    throw new Error('Knowledge ontology is unavailable; nothing was remembered')
  }
  const prefix = scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`
  const excerpt = Buffer.from(input.excerpt)
  const retainedPath = `artifacts/${requestId}/excerpt.txt`
  const descriptor = canonicalKnowledgeSource({
    format: 'knowledge-source-v1',
    path: retainedPath,
    sha256: knowledgeDigest(excerpt),
    attribution: input.attribution,
    filename: 'excerpt.txt',
    mediaType: 'text/plain',
    size: excerpt.length
  })
  const sourceId = knowledgeDigest(descriptor)
  const create = (path: string, bytes: Buffer): KnowledgePublication['changes'][number] => ({
    path: `${prefix}/${path}`,
    beforeHash: null,
    beforeBytesBase64: null,
    bytesBase64: bytes.toString('base64')
  })
  const pages = knowledgeEntityPages(catalog)
  const keys = new Map(
    catalog.current
      .filter((record) => record.metadata.kind === 'claim')
      .map((record) => [duplicateKey(record.metadata, record.body), record.metadata.id])
  )
  const impact: Extract<NonNullable<KnowledgePublication['impact']>, unknown[]> = []
  const inserted: KnowledgeRecord[] = []
  for (const [index, item] of input.items.entries()) {
    const resolved = item.subject
      ? exactKnowledgeSubjects(
          catalog.current.filter((record) => record.metadata.kind === 'page'),
          item.subject
        )
      : knowledgeRememberSubjects(pages, item)
    const metadata: KnowledgeEnvelope = {
      format: 'knowledge-record-v1',
      id: randomUUID(),
      revision: 1,
      kind: 'claim',
      title: item.text.slice(0, 200),
      recorded_at: now,
      updated_at: now,
      scope,
      lifecycle: 'active',
      claim_kind: item.kind,
      assertion_origin: item.origin,
      attribution: input.attribution,
      evidence: [{ source: sourceId, quote: input.excerpt }],
      writtenByAgentId: agentId,
      ...(resolved.length === 1 ? { entities: [resolved[0]!.metadata.id] } : {}),
      ...(item.about ? { subject_hint: item.about } : {}),
      ...(item.occurred_at ? { occurred_at: item.occurred_at } : {}),
      ...(item.due_at ? { due_at: item.due_at } : {}),
      ...(item.owner ? { owner: item.owner } : {})
    }
    const key = duplicateKey(metadata, item.text)
    const duplicate = keys.get(key)
    impact.push({
      item: index,
      state: duplicate ? 'duplicate' : 'inserted',
      id: duplicate ?? metadata.id,
      subjectState:
        resolved.length === 1
          ? 'linked'
          : resolved.length > 1
            ? 'ambiguous'
            : item.subject
              ? 'missing'
              : 'unlinked'
    })
    if (duplicate) {
      continue
    }
    keys.set(key, metadata.id)
    const raw = encodeKnowledgeRecord(metadata, item.text)
    inserted.push({
      path: `claims/${metadata.id}.md`,
      metadata,
      body: item.text,
      raw,
      hash: knowledgeDigest(raw)
    })
  }
  const validated = validateKnowledgeCatalog(
    { ...catalog, records: [...catalog.records, ...inserted] },
    Date.parse(now),
    guards
  )
  if (
    inserted.some(
      (record) => !validated.current.some((eligible) => eligible.metadata.id === record.metadata.id)
    )
  ) {
    throw new Error(
      'Remember contains invalid dates or unavailable references; nothing was published'
    )
  }
  return {
    impact,
    changes: [
      create(retainedPath, excerpt),
      create(`artifacts/sources/${sourceId}.json`, Buffer.from(descriptor)),
      ...inserted.map((record) => create(record.path, Buffer.from(record.raw)))
    ],
    items: inserted.map((record) => ({
      id: record.metadata.id,
      revision: record.metadata.revision,
      hash: record.hash,
      ontologyFingerprint: catalog.ontology!.fingerprint
    })),
    guards: []
  }
}
