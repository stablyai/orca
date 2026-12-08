import {
  publishKnowledgeMutation,
  type KnowledgeMutationContext,
  type KnowledgeMutationAccess
} from './knowledge-mutation-publisher'
import { prepareKnowledgeBatch } from './knowledge-batch'
import { prepareKnowledgeSectionExtraction } from './knowledge-extract-section'
import { prepareKnowledgeAnnotation } from './knowledge-annotate'
import { prepareKnowledgeRecall } from './knowledge-recall'
import {
  knowledgeMutationSchema,
  type KnowledgeMutation,
  type PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import type { KnowledgePublicationJournal } from './knowledge-publication-journal'
import {
  fencedKnowledgeRecord,
  knowledgeLifecycleRecord,
  knowledgeReferences,
  prepareKnowledgeAssertion,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'
import { knowledgeDependentIds, knowledgeLifecycleImpact } from './knowledge-lifecycle-impact'
import { supersedeKnowledgeClaims } from './knowledge-supersede'
import { mergeKnowledgePages } from './knowledge-merge'
import { prepareKnowledgeBodyEdit } from './knowledge-body-edit'

export function prepareKnowledgeMutation(
  input: KnowledgeMutation,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  journal: KnowledgePublicationJournal
): PreparedKnowledgePublication {
  if (!catalog.ontology || input.expectedOntologyFingerprint !== catalog.ontology.fingerprint) {
    throw new Error('Knowledge ontology changed; read its current fingerprint before writing')
  }
  if ('undo' in input && input.undo && !input.undoOfRequestId) {
    throw new Error('Knowledge undo requires its original publication request ID')
  }
  const guards = journal.guards(scope)
  if (input.operation === 'publish_batch') {
    return prepareKnowledgeBatch(input, catalog, scope, agentId, now, guards)
  }
  if (input.operation === 'extract_section') {
    return prepareKnowledgeSectionExtraction(input, catalog, scope, agentId, now, guards)
  }
  if (input.operation === 'annotate') {
    return prepareKnowledgeAnnotation(input, catalog, scope, agentId, now, guards)
  }
  if (input.operation === 'recall') {
    return prepareKnowledgeRecall(input, catalog, scope, agentId, now, guards)
  }
  if (input.operation === 'edit_body') {
    return prepareKnowledgeBodyEdit(input, catalog, scope, agentId, now, guards)
  }
  if (input.operation === 'merge') {
    return mergeKnowledgePages(input, catalog, scope, agentId, now, journal)
  }
  if (input.operation === 'supersede') {
    return supersedeKnowledgeClaims(input, catalog, scope, agentId, now, journal)
  }
  if (input.operation === 'create_claim' || input.operation === 'create_relationship') {
    if ((input.operation === 'create_claim' ? 'claim' : 'relationship') !== input.input.kind) {
      throw new Error('Knowledge operation does not match its assertion kind')
    }
    const record = prepareKnowledgeAssertion(input.input, scope, agentId, now)
    validateKnowledgeWrites(catalog, [record], now, guards, true)
    return preparedKnowledgeRecords(catalog, scope, [record])
  }
  const target = fencedKnowledgeRecord(catalog, input, guards)
  if (input.operation === 'withdraw') {
    const record = knowledgeLifecycleRecord(
      target,
      'withdrawn',
      agentId,
      input.requestId,
      input.reason,
      now
    )
    return {
      ...preparedKnowledgeRecords(catalog, scope, [record]),
      impact: knowledgeLifecycleImpact(catalog.records, [target.metadata.id]),
      guards: [{ id: target.metadata.id, state: 'withdrawn' }]
    }
  }
  if (
    target.metadata.kind === 'page' ||
    target.metadata.lifecycle !== 'active' ||
    guards.has(target.metadata.id)
  ) {
    throw new Error('Only active or expired assertions can be corrected; edit pages with save_page')
  }
  validateKnowledgeWrites(catalog, [target], now, guards, true)
  const replacement = prepareKnowledgeAssertion(input.replacement, scope, agentId, now, target)
  const impact = knowledgeLifecycleImpact(catalog.records, [target.metadata.id])
  const dependents = knowledgeDependentIds(catalog.records, [target.metadata.id])
  if (knowledgeReferences(replacement.metadata).some((id) => dependents.has(id))) {
    throw new Error('Correction replacement may not depend on the original or its dependents')
  }

  const original = knowledgeLifecycleRecord(
    target,
    'superseded',
    agentId,
    input.requestId,
    input.reason,
    now
  )
  original.metadata.superseded_by = replacement.metadata.id
  const superseded = rewriteKnowledgeRecord(original, original.metadata)
  validateKnowledgeWrites(catalog, [superseded, replacement], now, guards, true)
  return {
    ...preparedKnowledgeRecords(catalog, scope, [superseded, replacement]),
    impact,
    guards: [{ id: target.metadata.id, state: 'superseded' }]
  }
}

export function publishKnowledgeLifecycleMutation(
  input: KnowledgeMutation,
  context: KnowledgeMutationContext,
  access: KnowledgeMutationAccess,
  readCatalog: () => Promise<KnowledgeCatalog>
) {
  const value = knowledgeMutationSchema.parse(input)
  const operation =
    'undoOfRequestId' in value && value.undoOfRequestId
      ? `${value.operation}_undo`
      : value.operation
  return publishKnowledgeMutation(
    context,
    value.requestId,
    operation,
    value,
    value.expectedVaultId,
    access,
    readCatalog,
    async (catalog, now) =>
      prepareKnowledgeMutation(value, catalog, access.scope, access.agentId, now, context.journal),
    value.operation === 'publish_batch'
      ? { source: value.source, expectedPreviousRequestId: value.expectedPreviousRequestId }
      : undefined
  )
}
