import type {
  KnowledgeEnvelope,
  KnowledgeEvidence,
  KnowledgeRecord
} from '../../../shared/knowledge/knowledge-record'

export function knowledgeAnnotationEvidence(metadata: KnowledgeEnvelope): KnowledgeEvidence[] {
  return [
    ...(metadata.attribution_confidence?.evidence ?? []),
    ...(metadata.identity?.candidates ?? []).flatMap((candidate) => candidate.evidence),
    ...(metadata.continuity ?? []).flatMap((link) => link.evidence)
  ]
}

export function knowledgeRecordEvidence(metadata: KnowledgeEnvelope): KnowledgeEvidence[] {
  return [
    ...new Map(
      [...(metadata.evidence ?? []), ...knowledgeAnnotationEvidence(metadata)].map((citation) => [
        JSON.stringify(citation),
        citation
      ])
    ).values()
  ]
}

export function knowledgeAnnotationValidator(records: readonly KnowledgeRecord[]) {
  const byId = new Map<string, KnowledgeRecord[]>()
  for (const record of records) {
    const matches = byId.get(record.metadata.id) ?? []
    matches.push(record)
    byId.set(record.metadata.id, matches)
  }
  return (metadata: KnowledgeEnvelope): string[] => {
    const problems: string[] = []
    const reference = (id: string, kind: KnowledgeEnvelope['kind']) => {
      const found = byId.get(id) ?? []
      if (id === metadata.id || found.length !== 1 || found[0]!.metadata.kind !== kind) {
        problems.push(`Invalid ${kind} annotation reference: ${id}`)
      }
    }
    if (
      metadata.source_event &&
      (metadata.kind !== 'claim' || metadata.claim_kind !== 'event' || !metadata.source_page)
    ) {
      problems.push('Source events require an event claim and its source page')
    }
    if (metadata.source_page) {
      reference(metadata.source_page, 'page')
    }
    if (metadata.identity) {
      if (metadata.kind !== 'page') {
        problems.push('Identity annotations require a page')
      }
      if (metadata.identity.status === 'resolved' && metadata.identity.candidates?.length) {
        problems.push('Resolved identity cannot retain unresolved candidates')
      }
      for (const candidate of metadata.identity.candidates ?? []) {
        reference(candidate.id, 'page')
      }
    }
    if (metadata.continuity?.length && metadata.kind !== 'claim') {
      problems.push('Continuity annotations require a claim')
    }
    for (const link of metadata.continuity ?? []) {
      reference(link.id, 'claim')
    }
    return problems
  }
}
