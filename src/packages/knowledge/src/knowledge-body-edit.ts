import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../../shared/knowledge/knowledge-mutation'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import {
  fencedKnowledgeRecord,
  preparedKnowledgeRecords,
  rewriteKnowledgeRecord,
  validateKnowledgeWrites
} from './knowledge-record-write'

function splitsCharacter(body: string, offset: number): boolean {
  return (
    offset > 0 &&
    offset < body.length &&
    /[\uD800-\uDBFF]/.test(body[offset - 1]!) &&
    /[\uDC00-\uDFFF]/.test(body[offset]!)
  )
}

export function prepareKnowledgeBodyEdit(
  input: Extract<KnowledgeMutation, { operation: 'edit_body' }>,
  catalog: KnowledgeCatalog,
  scope: KnowledgeScope,
  agentId: string,
  now: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): PreparedKnowledgePublication {
  const prior = fencedKnowledgeRecord(catalog, input, guards)
  if (prior.metadata.kind !== 'page' || !catalog.current.includes(prior)) {
    throw new Error('Only a current Knowledge page can have its body edited')
  }
  if (input.end < input.start || input.end > prior.body.length) {
    throw new Error('Knowledge body edit range is outside the observed body')
  }
  if (
    splitsCharacter(prior.body, input.start) ||
    splitsCharacter(prior.body, input.end) ||
    /[\uD800-\uDFFF]/u.test(input.replacement)
  ) {
    throw new Error('Knowledge body edits must preserve complete Unicode characters')
  }
  const record = rewriteKnowledgeRecord(
    prior,
    {
      ...prior.metadata,
      revision: prior.metadata.revision + 1,
      updated_at: now,
      writtenByAgentId: agentId
    },
    prior.body.slice(0, input.start) + input.replacement + prior.body.slice(input.end)
  )
  validateKnowledgeWrites(catalog, [record], now, guards)
  return preparedKnowledgeRecords(catalog, scope, [record])
}
