import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import {
  sameKnowledgeScope,
  type KnowledgeRecord,
  type KnowledgeScope
} from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import type { KnowledgePublicationJournal } from './knowledge-publication-journal'
import { knowledgePublicationRecord } from './knowledge-publication-records'
import {
  fencedKnowledgeRecord,
  knowledgeLifecycleRecord,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'
import { knowledgeLifecycleImpact } from './knowledge-lifecycle-impact'

function unique<T>(items: readonly T[]): T[] {
  return [...new Map(items.map((item) => [JSON.stringify(item), item])).values()]
}

function originalRecords(
  journal: KnowledgePublicationJournal,
  requestId: string,
  scope: KnowledgeScope,
  record: KnowledgeRecord
): { before: KnowledgeRecord; after: KnowledgeRecord } {
  const source = journal.mutation(requestId)
  if (
    source?.receipt.state !== 'published' ||
    source.plan.operation !== 'merge' ||
    !sameKnowledgeScope(source.plan.scope, scope)
  ) {
    throw new Error('Merge undo requires its published, scoped merge request')
  }
  const { before, after } = knowledgePublicationRecord(source.plan, record.metadata.id)
  if (!before) {
    throw new Error('The selected merge did not revise this page')
  }
  return { before, after }
}

export function mergeKnowledgePages(
  input: Extract<KnowledgeMutation, { operation: 'merge' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  journal: KnowledgePublicationJournal
): PreparedKnowledgePublication {
  const guards = journal.guards(scope)
  const absorbed = fencedKnowledgeRecord(catalog, input.absorbed, guards)
  const survivor = fencedKnowledgeRecord(catalog, input.survivor, guards)
  const type = catalog.types.get(absorbed.path)
  if (
    absorbed.metadata.id === survivor.metadata.id ||
    absorbed.metadata.kind !== 'page' ||
    survivor.metadata.kind !== 'page' ||
    !type ||
    type !== catalog.types.get(survivor.path)
  ) {
    throw new Error('Merge requires two distinct pages of the same ontology type')
  }
  let retired: KnowledgeRecord
  let retained: KnowledgeRecord
  const conflicts: string[] = []
  if (input.undoOfRequestId) {
    if (
      input.body !== undefined ||
      absorbed.metadata.lifecycle !== 'merged' ||
      absorbed.metadata.merged_into !== survivor.metadata.id ||
      !absorbed.metadata.lifecycle_change ||
      typeof absorbed.metadata.lifecycle_change !== 'object' ||
      !('request_id' in absorbed.metadata.lifecycle_change) ||
      absorbed.metadata.lifecycle_change.request_id !== input.undoOfRequestId ||
      !catalog.current.includes(survivor)
    ) {
      throw new Error(
        'Only this merge can be undone; neither page may have been withdrawn or redirected again'
      )
    }
    const original = originalRecords(journal, input.undoOfRequestId, scope, survivor)
    const source = originalRecords(journal, input.undoOfRequestId, scope, absorbed)
    if (
      source.after.metadata.merged_into !== survivor.metadata.id ||
      original.after.metadata.lifecycle !== 'active'
    ) {
      throw new Error('Merge undo target does not match its original survivor')
    }
    retired = knowledgeLifecycleRecord(
      absorbed,
      'active',
      agentId,
      input.requestId,
      input.reason,
      now
    )
    delete retired.metadata.merged_into
    retired = rewriteKnowledgeRecord(retired, retired.metadata)
    retained = knowledgeLifecycleRecord(
      survivor,
      'active',
      agentId,
      input.requestId,
      input.reason,
      now
    )
    for (const key of ['aliases', 'tags', 'evidence', 'merged_from'] as const) {
      const prior: unknown = original.before.metadata[key]
      const merged: unknown = original.after.metadata[key]
      const current: unknown = retained.metadata[key]
      if (!Array.isArray(merged) || !Array.isArray(current)) {
        continue
      }
      const old = new Set((Array.isArray(prior) ? prior : []).map((item) => JSON.stringify(item)))
      const additions = new Set(
        merged.filter((item) => !old.has(JSON.stringify(item))).map((item) => JSON.stringify(item))
      )
      const kept = current.filter((item) => !additions.has(JSON.stringify(item)))
      if (kept.length || Array.isArray(prior)) {
        Object.assign(retained.metadata, { [key]: kept })
      } else {
        delete retained.metadata[key]
      }
    }
    const fields = { ...retained.metadata.fields }
    for (const [key, value] of Object.entries(original.after.metadata.fields ?? {})) {
      if (
        !(key in (original.before.metadata.fields ?? {})) &&
        JSON.stringify(fields[key]) === JSON.stringify(value)
      ) {
        delete fields[key]
      }
    }
    retained.metadata.fields = fields
    retained = rewriteKnowledgeRecord(
      retained,
      retained.metadata,
      survivor.body === original.after.body ? original.before.body : survivor.body
    )
  } else {
    if (!catalog.current.includes(absorbed) || !catalog.current.includes(survivor)) {
      throw new Error('Only current pages can be merged')
    }
    retired = knowledgeLifecycleRecord(
      absorbed,
      'merged',
      agentId,
      input.requestId,
      input.reason,
      now
    )
    retired.metadata.merged_into = survivor.metadata.id
    retired = rewriteKnowledgeRecord(retired, retired.metadata)
    retained = knowledgeLifecycleRecord(
      survivor,
      'active',
      agentId,
      input.requestId,
      input.reason,
      now
    )
    retained.metadata.aliases = unique([
      ...(survivor.metadata.aliases ?? []),
      absorbed.metadata.title,
      ...(absorbed.metadata.aliases ?? [])
    ])
    retained.metadata.tags = unique([
      ...(survivor.metadata.tags ?? []),
      ...(absorbed.metadata.tags ?? [])
    ])
    retained.metadata.evidence = unique([
      ...(survivor.metadata.evidence ?? []),
      ...(absorbed.metadata.evidence ?? [])
    ])
    const prior: unknown = survivor.metadata.merged_from
    retained.metadata.merged_from = unique([
      ...(Array.isArray(prior) ? prior : []),
      absorbed.metadata.id
    ])
    retained.metadata.fields = { ...absorbed.metadata.fields, ...survivor.metadata.fields }
    for (const [key, value] of Object.entries(absorbed.metadata.fields ?? {})) {
      if (
        key in (survivor.metadata.fields ?? {}) &&
        JSON.stringify(survivor.metadata.fields?.[key]) !== JSON.stringify(value)
      ) {
        conflicts.push(key)
      }
    }
    const body = input.body ?? survivor.body
    retained = rewriteKnowledgeRecord(retained, retained.metadata, body)
  }
  validateKnowledgeWrites(catalog, [retired, retained], now, guards)
  return {
    ...preparedKnowledgeRecords(catalog, scope, [retired, retained]),
    impact: {
      ...knowledgeLifecycleImpact(catalog.records, [absorbed.metadata.id]),
      conflicts: conflicts.slice(0, 100)
    },
    ...(input.undoOfRequestId ? { undoOfRequestId: input.undoOfRequestId } : {})
  }
}
