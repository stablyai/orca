import { randomUUID } from 'node:crypto'
import type { KnowledgeRememberInput } from '../../shared/knowledge/knowledge-remember'
import type {
  KnowledgeEnvelope,
  KnowledgeRecord,
  KnowledgeScope
} from '../../shared/knowledge/knowledge-record'
import type { PreparedKnowledgePublication } from '../../shared/knowledge/knowledge-mutation'
import type { KnowledgePublication } from '../../shared/knowledge/knowledge-publication'
import { encodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import { canonicalKnowledgeSource } from './knowledge-evidence'
import { validateKnowledgeCatalog, type KnowledgeCatalog } from './knowledge-catalog'

function normalized(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
}

function exact(pages: readonly KnowledgeRecord[], name: string): KnowledgeRecord[] {
  return pages.filter(
    (page) =>
      page.metadata.id === name ||
      [page.metadata.title, ...(page.metadata.aliases ?? [])].some(
        (alias) => normalized(alias) === normalized(name)
      )
  )
}

function subjects(
  pages: readonly KnowledgeRecord[],
  item: KnowledgeRememberInput['items'][number]
): KnowledgeRecord[] {
  if (item.subject) {
    return exact(pages, item.subject)
  }
  if (!item.infer_subject) {
    return []
  }
  const hinted = item.about
    ? [item.about, ...item.about.split(/[,;]/)].flatMap((hint) => exact(pages, hint))
    : []
  const uniqueHints = [...new Map(hinted.map((page) => [page.metadata.id, page])).values()]
  if (uniqueHints.length) {
    return uniqueHints
  }
  const text = ` ${normalized(item.text)} `
  const mentioned = (phrase: string) =>
    new RegExp(
      `(?:^|[^\\p{L}\\p{N}_])${normalized(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}_])`,
      'u'
    ).test(text)
  const matched = pages.filter((page) =>
    [page.metadata.id, page.metadata.title, ...(page.metadata.aliases ?? [])].some(
      (name) =>
        !(page.metadata.type === 'person' && !normalized(name).includes(' ')) && mentioned(name)
    )
  )
  if (matched.length !== 1) {
    return matched
  }
  const competitors = pages.filter(
    (page) =>
      page !== matched[0] &&
      ['person', 'company', 'project'].includes(page.metadata.type ?? '') &&
      [page.metadata.title, ...(page.metadata.aliases ?? [])].some((name) =>
        mentioned(normalized(name).split(' ')[0]!)
      )
  )
  return [...matched, ...competitors]
}

function duplicateKey(metadata: KnowledgeEnvelope, text: string): string {
  return JSON.stringify([
    normalized(text),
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
  const entityTypes = new Set(
    catalog.ontology.definitions
      .filter(
        (definition) =>
          definition.kind === 'page' &&
          (definition.primitive === 'entity' ||
            ['concept', 'project', 'deal'].includes(definition.name))
      )
      .map((definition) => definition.name)
  )
  const pages = catalog.current.filter(
    (record) =>
      record.metadata.kind === 'page' && entityTypes.has(catalog.types.get(record.path) ?? '')
  )
  const keys = new Map(
    catalog.current
      .filter((record) => record.metadata.kind === 'claim')
      .map((record) => [duplicateKey(record.metadata, record.body), record.metadata.id])
  )
  const impact: Extract<NonNullable<KnowledgePublication['impact']>, unknown[]> = []
  const inserted: KnowledgeRecord[] = []
  for (const [index, item] of input.items.entries()) {
    const resolved = item.subject
      ? exact(
          catalog.current.filter((record) => record.metadata.kind === 'page'),
          item.subject
        )
      : subjects(pages, item)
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
