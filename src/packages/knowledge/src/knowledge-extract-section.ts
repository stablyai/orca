import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeRecord, KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgePageSections } from './knowledge-page-budget'
import { knowledgeLinkGraph } from './knowledge-markdown-links'
import { effectiveKnowledgeRecord, knowledgeRecordRedirects } from './knowledge-record-redirects'
import {
  carryKnowledgeSectionLinks,
  knowledgeRelativeHref,
  verifyKnowledgeSectionLinks
} from './knowledge-extraction-links'
import { prepareKnowledgePage } from './knowledge-save-page'
import { decodeKnowledgeRecord } from './knowledge-record-codec'
import {
  fencedKnowledgeRecord,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'

export function prepareKnowledgeSectionExtraction(
  input: Extract<KnowledgeMutation, { operation: 'extract_section' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  const page = (fence: Extract<KnowledgeMutation, { operation: 'extract_section' }>['source']) => {
    const record = fencedKnowledgeRecord(catalog, fence, guards)
    if (record.metadata.kind !== 'page' || !catalog.current.includes(record)) {
      throw new Error('Knowledge extraction requires current pages with fresh fences')
    }
    return record
  }
  const source = page(input.source)
  const section = knowledgePageSections(source.body).find(
    (value) => value.start === input.sectionStart
  )
  if (!section) {
    throw new Error('Knowledge section heading is unavailable at the observed offset')
  }
  const original = source.body.slice(section.start, section.end)
  const target = 'id' in input.destination ? page(input.destination) : undefined
  const graph = knowledgeLinkGraph(catalog, guards)
  const redirects = knowledgeRecordRedirects(catalog, guards)
  if (target) {
    if (target.metadata.id === source.metadata.id) {
      throw new Error('Knowledge sections cannot move to their own page')
    }
    const related = catalog.current.some((record) => {
      const metadata = effectiveKnowledgeRecord(record, redirects).metadata
      return (
        metadata.kind === 'relationship' &&
        ((metadata.from === source.metadata.id && metadata.to === target.metadata.id) ||
          (metadata.to === source.metadata.id && metadata.from === target.metadata.id))
      )
    })
    if (!graph.neighbours.get(source.metadata.id)?.has(target.metadata.id) && !related) {
      throw new Error(
        'Knowledge extraction destination must be connected by a body link or relationship'
      )
    }
  }
  const prepared = !('id' in input.destination)
    ? prepareKnowledgePage(
        {
          ...input.destination,
          requestId: input.requestId,
          expectedVaultId: input.expectedVaultId,
          expectedOntologyFingerprint: input.expectedOntologyFingerprint,
          body: ''
        },
        catalog,
        scope,
        agentId,
        now,
        guards
      )
    : undefined
  const destination =
    target ??
    decodeKnowledgeRecord(prepared!.path, Buffer.from(prepared!.change.bytesBase64, 'base64'))
  const moved = carryKnowledgeSectionLinks(
    source,
    section,
    destination.path,
    catalog.current,
    graph
  )
  const join =
    destination.body +
    (!destination.body || destination.body.endsWith('\n\n')
      ? ''
      : destination.body.endsWith('\n')
        ? '\n'
        : '\n\n')
  const carried = (catalog.evidence.get(source.path) ?? []).filter(
    (citation) =>
      (citation.quote && original.includes(citation.quote)) ||
      (citation.path && original.includes(citation.path)) ||
      (typeof citation.filename === 'string' &&
        citation.filename.length >= 5 &&
        original.includes(citation.filename))
  )
  const evidence = [
    ...new Map(
      [...(destination.metadata.evidence ?? []), ...carried, ...(input.evidence ?? [])].map(
        (citation) => [JSON.stringify(citation), citation]
      )
    ).values()
  ]
  const stamp = { updated_at: now, writtenByAgentId: agentId }
  const landed = rewriteKnowledgeRecord(
    destination,
    {
      ...destination.metadata,
      ...stamp,
      revision: target ? target.metadata.revision + 1 : 1,
      ...(evidence.length ? { evidence } : {})
    },
    join + moved.text + (moved.text.endsWith('\n') ? '' : '\n')
  )
  const headingEnd = source.body.indexOf('\n', section.start)
  const heading = source.body.slice(
    section.start,
    headingEnd === -1 || headingEnd > section.end ? section.end : headingEnd
  )
  const label = destination.metadata.title.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')
  const stub = `${heading}\n\n${input.summary} See [${label}](<${knowledgeRelativeHref(source.path, destination.path)}>).${/\n\s*\n$/.test(original) ? '\n\n' : '\n'}`
  const shrunk = rewriteKnowledgeRecord(
    source,
    { ...source.metadata, ...stamp, revision: source.metadata.revision + 1 },
    source.body.slice(0, section.start) + stub + source.body.slice(section.end)
  )
  const claims: KnowledgeRecord[] = catalog.current.flatMap((record) => {
    const projected = effectiveKnowledgeRecord(record, redirects)
    if (
      projected.metadata.kind !== 'claim' ||
      !moved.linked.has(record.metadata.id) ||
      !projected.metadata.entities?.includes(source.metadata.id) ||
      projected.metadata.entities[0] === destination.metadata.id
    ) {
      return []
    }
    return [
      rewriteKnowledgeRecord(record, {
        ...record.metadata,
        ...stamp,
        revision: record.metadata.revision + 1,
        entities: [
          destination.metadata.id,
          ...projected.metadata.entities.filter((id) => id !== destination.metadata.id)
        ],
        annotation_change: {
          reason: input.reason,
          actor: agentId,
          request_id: input.requestId,
          at: now
        }
      })
    ]
  })
  const records = [shrunk, landed, ...claims]
  const after = validateKnowledgeWrites(catalog, records, now, guards)
  verifyKnowledgeSectionLinks(
    moved,
    { source, destination: target, graph },
    { source: shrunk, destination: landed, graph: knowledgeLinkGraph(after, guards) },
    section,
    section.start + stub.length,
    join.length
  )
  return preparedKnowledgeRecords(catalog, scope, records)
}
