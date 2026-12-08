import { knowledgeAnnotationValidator } from './knowledge-annotations'
import { defaultKnowledgeOntologySource, resolveKnowledgeOntology } from './knowledge-ontology'
import { knowledgeDateInterval } from '../../../shared/knowledge/knowledge-temporal'
import { approvedKnowledgeRecall } from '../../../shared/knowledge/knowledge-recall'
import type {
  KnowledgeDefinition,
  KnowledgeOntology
} from '../../../shared/knowledge/knowledge-ontology'
import type {
  KnowledgeEnvelope,
  KnowledgeRecord,
  KnowledgeScope
} from '../../../shared/knowledge/knowledge-record'
import { knowledgeRecordRedirects } from './knowledge-record-redirects'
import { knowledgeLinkGraph } from './knowledge-markdown-links'
import { scanKnowledgePartition, type KnowledgeParsedCatalog } from './knowledge-scan'

export type KnowledgeCatalog = KnowledgeParsedCatalog & {
  current: KnowledgeRecord[]
  types: Map<string, string>
}

export function emptyKnowledgeCatalog(): KnowledgeCatalog {
  const source = defaultKnowledgeOntologySource()
  return {
    records: [],
    current: [],
    types: new Map(),
    diagnostics: [],
    duplicateIds: new Set(),
    invalidEvidenceIds: new Set(),
    evidence: new Map(),
    ontology: resolveKnowledgeOntology([source], []),
    ontologySources: [source]
  }
}

export async function readKnowledgeCatalog(
  vaultRoot: string,
  scope: KnowledgeScope,
  now: number,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>,
  includeInactive = false
): Promise<KnowledgeCatalog> {
  return validateKnowledgeCatalog(
    await scanKnowledgePartition(vaultRoot, scope),
    now,
    guards,
    new Set(),
    includeInactive
  )
}

function recordType(record: KnowledgeRecord, ontology: KnowledgeOntology): string {
  const { metadata } = record
  if (metadata.kind === 'claim') {
    return metadata.claim_kind ?? ''
  }
  if (metadata.kind === 'relationship') {
    return metadata.label ?? ''
  }
  if (metadata.type) {
    return metadata.type
  }
  const candidates = ontology.definitions
    .filter((definition) => definition.kind === 'page')
    .map((definition) => ({
      definition,
      length: Math.max(
        0,
        ...[definition.directory, ...(definition.path_prefixes ?? [])]
          .filter((prefix) => record.path.startsWith(prefix))
          .map((prefix) => prefix.length)
      )
    }))
    .filter((candidate) => candidate.length > 0)
    .sort((a, b) => b.length - a.length)
  return candidates[0] && candidates[0].length !== candidates[1]?.length
    ? candidates[0].definition.name
    : ''
}

function fieldProblems(definition: KnowledgeDefinition, metadata: KnowledgeEnvelope): string[] {
  const problems: string[] = []
  for (const field of definition.fields) {
    const value = metadata.fields?.[field.name]
    if (value === undefined) {
      if (field.required) {
        problems.push(`Missing required field: ${field.name}`)
      }
    } else if (
      (field.type === 'string[]'
        ? !Array.isArray(value) || !value.every((item) => typeof item === 'string')
        : typeof value !== field.type) ||
      (field.values && (typeof value !== 'string' || !field.values.includes(value)))
    ) {
      problems.push(`Invalid field: ${field.name}`)
    }
  }
  return problems
}

function validDate(value: string, dateOnly: boolean): boolean {
  if (!dateOnly && (!value.includes('T') || !value.endsWith('Z'))) {
    return false
  }
  try {
    knowledgeDateInterval(value)
    return true
  } catch {
    return false
  }
}

function dateProblems(metadata: KnowledgeEnvelope): string[] {
  const problems: string[] = []
  for (const field of [
    'recorded_at',
    'updated_at',
    'valid_from',
    'valid_until',
    'expires_at',
    'occurred_at',
    'due_at'
  ] as const) {
    const value = metadata[field]
    if (value !== undefined && !validDate(value, field === 'occurred_at' || field === 'due_at')) {
      problems.push(`Invalid structured date: ${field}`)
    }
  }
  if (
    metadata.valid_from &&
    metadata.valid_until &&
    Date.parse(metadata.valid_from) >= Date.parse(metadata.valid_until)
  ) {
    problems.push('Validity window must end after its start')
  }
  return problems
}

function inWindow(metadata: KnowledgeEnvelope, now: number): boolean {
  return (
    (!metadata.valid_from || Date.parse(metadata.valid_from) <= now) &&
    (!metadata.valid_until || now < Date.parse(metadata.valid_until)) &&
    (!metadata.expires_at || now < Date.parse(metadata.expires_at))
  )
}

export function validateKnowledgeCatalog(
  parsed: KnowledgeParsedCatalog,
  now: number,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>,
  ignoreWindowsFor: ReadonlySet<string> = new Set(),
  includeInactive = false
): KnowledgeCatalog {
  const diagnostics = [...parsed.diagnostics]
  const annotationProblems = knowledgeAnnotationValidator(parsed.records)
  const types = new Map<string, string>()
  const valid = new Map<string, KnowledgeRecord>()
  const definitions = new Map(
    parsed.ontology?.definitions.map((definition) => [definition.name, definition]) ?? []
  )
  const addIssue = (record: KnowledgeRecord, code: string, message: string) => {
    diagnostics.push({ path: record.path, code, message })
  }
  for (const record of parsed.records) {
    const { metadata } = record
    if (metadata.recall !== undefined && !approvedKnowledgeRecall(record)) {
      addIssue(
        record,
        'invalid-recall',
        'Recall metadata is invalid or lacks eligible private approval'
      )
    }
    const type = parsed.ontology ? recordType(record, parsed.ontology) : ''
    types.set(record.path, type)
    const definition = definitions.get(type)
    const problems = [...dateProblems(metadata), ...annotationProblems(metadata)]
    if (metadata.kind === 'claim') {
      if (!metadata.claim_kind || !metadata.assertion_origin) {
        problems.push('Claims require claim_kind and assertion_origin')
      }
    } else if (!definition || definition.kind !== metadata.kind) {
      problems.push('Record type is not declared by the active ontology')
    } else {
      problems.push(...fieldProblems(definition, metadata))
      if (!record.path.startsWith(definition.directory)) {
        addIssue(record, 'filing', `Preferred filing location: ${definition.directory}`)
      }
    }
    if (metadata.kind === 'relationship' && (!metadata.from || !metadata.to)) {
      problems.push('Relationships require both endpoints')
    }
    for (const problem of problems) {
      addIssue(record, 'invalid-record', problem)
    }
    if (
      parsed.ontology &&
      problems.length === 0 &&
      !parsed.duplicateIds.has(metadata.id) &&
      !parsed.invalidEvidenceIds.has(metadata.id) &&
      (metadata.lifecycle === 'active' ||
        (includeInactive && metadata.lifecycle === 'superseded')) &&
      (!guards.has(metadata.id) ||
        (includeInactive &&
          metadata.lifecycle === 'superseded' &&
          guards.get(metadata.id) === 'superseded')) &&
      (includeInactive || ignoreWindowsFor.has(metadata.id) || inWindow(metadata, now))
    ) {
      valid.set(metadata.id, record)
    }
  }
  const redirects = knowledgeRecordRedirects(
    { ...parsed, diagnostics, types, current: [...valid.values()] },
    guards
  )
  for (const record of parsed.records) {
    if (
      record.metadata.lifecycle === 'merged' &&
      !guards.has(record.metadata.id) &&
      !redirects.has(record.metadata.id)
    ) {
      addIssue(
        record,
        'invalid-redirect',
        'Merged record has a cyclic, unavailable or invalid survivor'
      )
    }
    if (record.metadata.lifecycle === 'active' && guards.has(record.metadata.id)) {
      addIssue(
        record,
        'lifecycle-guard',
        'Restored active bytes cannot override the durable lifecycle guard'
      )
    }
  }
  const target = (id: string): KnowledgeRecord | undefined => {
    const redirect = redirects.get(id)
    return valid.get(redirect?.metadata.id ?? id)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const [id, record] of valid) {
      const { metadata } = record
      const missing = (metadata.dependencies ?? []).some((dependency) => !target(dependency))
      const pageRefs = [
        ...(metadata.entities ?? []),
        ...(metadata.owner ? [metadata.owner] : []),
        ...(metadata.source_page ? [metadata.source_page] : []),
        ...(metadata.from ? [metadata.from] : []),
        ...(metadata.to ? [metadata.to] : [])
      ]
      const unavailable = missing || pageRefs.some((ref) => target(ref)?.metadata.kind !== 'page')
      const definition = definitions.get(types.get(record.path) ?? '')
      const wrongEndpoints =
        metadata.kind === 'relationship' &&
        [
          [metadata.from, definition?.from_types],
          [metadata.to, definition?.to_types]
        ].some(([endpoint, allowed]) => {
          if (typeof endpoint !== 'string' || !Array.isArray(allowed) || allowed.length === 0) {
            return false
          }
          const page = target(endpoint)
          return !page || !allowed.includes(types.get(page.path) ?? '')
        })
      if (unavailable || wrongEndpoints) {
        valid.delete(id)
        changed = true
        addIssue(
          record,
          'unavailable-reference',
          wrongEndpoints
            ? 'Relationship endpoint type violates the ontology'
            : 'Structured reference is unavailable'
        )
      }
    }
  }
  const catalog = { ...parsed, diagnostics, types, current: [...valid.values()] }
  const graph = knowledgeLinkGraph(catalog, guards)
  for (const record of catalog.current) {
    for (const link of graph.links.get(record.metadata.id) ?? []) {
      if (link.status !== 'resolved') {
        addIssue(record, `${link.status}-link`, `Authored link is ${link.status}: ${link.href}`)
      }
    }
  }
  return catalog
}
