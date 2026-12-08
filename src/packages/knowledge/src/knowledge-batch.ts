import { randomUUID } from 'node:crypto'
import { knowledgeBatchItemSchema } from '../../../shared/knowledge/knowledge-batch'
import {
  knowledgeAssertionDraftSchema,
  knowledgeRecordFenceSchema
} from '../../../shared/knowledge/knowledge-assertion'
import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeRecord, KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { draftKnowledgePage } from './knowledge-save-page'
import { resolveKnowledgeBatchReferences } from './knowledge-batch-references'
import {
  fencedKnowledgeRecord,
  prepareKnowledgeAssertion,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'

export function prepareKnowledgeBatch(
  input: Extract<KnowledgeMutation, { operation: 'publish_batch' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  const ids = new Map(input.items.map((item) => [item.key, item.input.id ?? randomUUID()]))
  if (new Set(ids.values()).size !== ids.size) {
    throw new Error('Knowledge batch edits the same record more than once')
  }
  const items = input.items.map((item) =>
    knowledgeBatchItemSchema.parse({
      ...item,
      input: resolveKnowledgeBatchReferences(item.input, ids)
    })
  )
  const records: KnowledgeRecord[] = []
  for (const item of items) {
    const id = ids.get(item.key)!
    const { id: targetId, expectedRevision, expectedHash, ...fields } = item.input
    const prior = targetId
      ? fencedKnowledgeRecord(
          catalog,
          knowledgeRecordFenceSchema.parse({ id: targetId, expectedRevision, expectedHash }),
          guards
        )
      : undefined
    if (prior && (prior.metadata.kind !== item.kind || !catalog.current.includes(prior))) {
      throw new Error('Knowledge batch edits require a current record of the same kind')
    }
    let record: KnowledgeRecord
    if (item.kind === 'page') {
      record = draftKnowledgePage(
        {
          ...item.input,
          expectedVaultId: input.expectedVaultId,
          expectedOntologyFingerprint: input.expectedOntologyFingerprint
        },
        {
          ...catalog,
          records: [
            ...catalog.records,
            ...records.filter(
              (entry) => !catalog.records.some((old) => old.metadata.id === entry.metadata.id)
            )
          ]
        },
        scope,
        agentId,
        now,
        id
      )
    } else {
      const shape = knowledgeAssertionDraftSchema.options.find(
        (schema) => schema.shape.kind.value === item.kind
      )!.shape
      const inherited = prior
        ? Object.fromEntries(
            Object.keys(shape)
              .filter(
                (key) =>
                  key !== 'kind' &&
                  key !== 'body' &&
                  key !== 'metadata' &&
                  prior.metadata[key] !== undefined
              )
              .map((key) => [key, prior.metadata[key]])
          )
        : {}
      const draft = knowledgeAssertionDraftSchema.parse({
        ...inherited,
        ...fields,
        kind: item.kind,
        body: fields.body ?? prior?.body
      })
      const proposed = prepareKnowledgeAssertion(draft, scope, agentId, now, undefined, id)
      record = prior
        ? rewriteKnowledgeRecord(
            prior,
            {
              ...prior.metadata,
              ...proposed.metadata,
              revision: prior.metadata.revision + 1,
              recorded_at: prior.metadata.recorded_at
            },
            proposed.body
          )
        : proposed
    }
    if (
      [...catalog.records, ...records].some(
        (other) =>
          other.metadata.id !== record.metadata.id &&
          other.path.toLowerCase() === record.path.toLowerCase()
      )
    ) {
      throw new Error('Knowledge batch contains a colliding record path')
    }
    records.push(record)
  }
  const changedPaths = new Set(records.map((record) => record.path))
  const validated = validateKnowledgeWrites(
    {
      ...catalog,
      diagnostics: catalog.diagnostics.filter((problem) => !changedPaths.has(problem.path))
    },
    records,
    now,
    guards,
    true
  )
  const issue = validated.diagnostics.find(
    (problem) => changedPaths.has(problem.path) && problem.code !== 'filing'
  )
  if (issue) {
    throw new Error(`Invalid Knowledge batch: ${issue.message}`)
  }
  const prepared = preparedKnowledgeRecords(catalog, scope, records)
  return {
    ...prepared,
    items: prepared.items?.map((record, index) => ({ ...record, key: items[index]!.key }))
  }
}
