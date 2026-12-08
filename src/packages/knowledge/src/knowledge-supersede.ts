import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeScope, KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import type { KnowledgePublicationJournal } from './knowledge-publication-journal'
import { sameKnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import { knowledgeRecordRedirects } from './knowledge-record-redirects'
import { knowledgePublicationRecord } from './knowledge-publication-records'
import {
  fencedKnowledgeRecord,
  knowledgeLifecycleRecord,
  knowledgeReferences,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'
import { knowledgeDependentIds, knowledgeLifecycleImpact } from './knowledge-lifecycle-impact'

export function supersedeKnowledgeClaims(
  input: Extract<KnowledgeMutation, { operation: 'supersede' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  journal: KnowledgePublicationJournal
): PreparedKnowledgePublication {
  const guards = journal.guards(scope)
  const by = fencedKnowledgeRecord(catalog, input.by, guards, Boolean(input.undoOfRequestId))
  if (by.metadata.kind !== 'claim' || (!input.undoOfRequestId && !catalog.current.includes(by))) {
    throw new Error('Supersession replacement must be a current claim')
  }
  const redirects = knowledgeRecordRedirects(catalog, guards)
  const subjects = (record: KnowledgeRecord) =>
    [
      ...(record.metadata.entities ?? []),
      ...(record.metadata.source_page ? [record.metadata.source_page] : [])
    ].map((id) => redirects.get(id)?.metadata.id ?? id)
  const shared = new Set(subjects(by))
  const targets = input.targets.map((fence) => fencedKnowledgeRecord(catalog, fence, guards))
  if (
    new Set(targets.map((record) => record.metadata.id)).size !== targets.length ||
    targets.some((record) => record.metadata.id === by.metadata.id)
  ) {
    throw new Error('Supersession targets must be distinct from each other and the replacement')
  }
  const changed: KnowledgeRecord[] = []
  let original: ReturnType<KnowledgePublicationJournal['mutation']> = null
  if (input.undoOfRequestId) {
    original = journal.mutation(input.undoOfRequestId)
    if (
      original?.receipt.state !== 'published' ||
      original.plan.operation !== 'supersede' ||
      !sameKnowledgeScope(original.plan.scope, scope)
    ) {
      throw new Error('Supersede undo requires its published, scoped original request')
    }
  }
  for (const record of targets) {
    if (record.metadata.kind !== 'claim') {
      throw new Error('Only claims can be superseded')
    }
    if (original) {
      const { before: previous } = knowledgePublicationRecord(original.plan, record.metadata.id)
      if (
        !previous ||
        previous.metadata.id !== record.metadata.id ||
        previous.metadata.lifecycle !== 'active' ||
        record.metadata.lifecycle !== 'superseded' ||
        record.metadata.superseded_by !== by.metadata.id ||
        !record.metadata.lifecycle_change ||
        typeof record.metadata.lifecycle_change !== 'object' ||
        !('request_id' in record.metadata.lifecycle_change) ||
        record.metadata.lifecycle_change.request_id !== input.undoOfRequestId ||
        !original.plan.guards.some(
          (guard) => guard.id === record.metadata.id && guard.state === 'superseded'
        )
      ) {
        throw new Error('This claim was not superseded by the selected operation and replacement')
      }
      const restored = knowledgeLifecycleRecord(
        record,
        'active',
        agentId,
        input.requestId,
        input.reason,
        now
      )
      delete restored.metadata.superseded_by
      changed.push(rewriteKnowledgeRecord(restored, restored.metadata))
      guards.delete(record.metadata.id)
    } else {
      if (!catalog.current.includes(record) || !subjects(record).some((id) => shared.has(id))) {
        throw new Error(
          'Superseded claims must be current and share a linked page with the replacement'
        )
      }
      const dependents = knowledgeDependentIds(catalog.records, [record.metadata.id])
      if (knowledgeReferences(by.metadata).some((id) => dependents.has(id))) {
        throw new Error('Supersession replacement may not depend on its target or dependents')
      }
      const next = knowledgeLifecycleRecord(
        record,
        'superseded',
        agentId,
        input.requestId,
        input.reason,
        now
      )
      next.metadata.superseded_by = by.metadata.id
      changed.push(rewriteKnowledgeRecord(next, next.metadata))
    }
  }
  validateKnowledgeWrites(catalog, changed, now, guards, true)
  return {
    ...preparedKnowledgeRecords(catalog, scope, changed),
    impact: knowledgeLifecycleImpact(
      catalog.records,
      targets.map((record) => record.metadata.id)
    ),
    guards: targets.map((record) => ({
      id: record.metadata.id,
      state: original ? 'restored' : 'superseded'
    })),
    ...(input.undoOfRequestId ? { undoOfRequestId: input.undoOfRequestId } : {})
  }
}
