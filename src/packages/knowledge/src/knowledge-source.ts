import { boundedKnowledgeResponse } from './knowledge-query'
import type { KnowledgeMutationContext } from './knowledge-mutation-publisher'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type {
  KnowledgeSource,
  KnowledgeSourceCheck
} from '../../../shared/knowledge/knowledge-source'
import type { KnowledgePublicationJournal } from './knowledge-publication-journal'

export function checkKnowledgeSource(
  db: SyncDatabase,
  journal: KnowledgePublicationJournal,
  scope: KnowledgeScope,
  source: KnowledgeSource
): KnowledgeSourceCheck {
  journal.assertReadable()
  const row = db
    .prepare(
      `SELECT request_id FROM publications
       WHERE scope=? AND operation='publish_batch'
         AND json_extract(plan,'$.source.provider')=? AND json_extract(plan,'$.source.key')=?
       ORDER BY sequence DESC LIMIT 1`
    )
    .get(
      scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`,
      source.provider,
      source.key
    )
  if (!row) {
    return { state: 'missing', receipt: null }
  }
  const latest = journal.mutation(String(row.request_id))!
  return {
    state: latest.plan.source!.sha256 === source.sha256 ? 'unchanged' : 'changed',
    receipt: latest.receipt
  }
}

export function assertKnowledgeSourcePredecessor(
  db: SyncDatabase,
  journal: KnowledgePublicationJournal,
  plan: Pick<KnowledgePublication, 'source' | 'scope' | 'expectedPreviousRequestId'>
): KnowledgeSourceCheck | null {
  if (!plan.source) {
    return null
  }
  const checked = checkKnowledgeSource(db, journal, plan.scope, plan.source)
  if (
    checked.state !== 'unchanged' &&
    (checked.receipt?.requestId ?? undefined) !== plan.expectedPreviousRequestId
  ) {
    throw new Error('Knowledge source changed; source_check and pass expectedPreviousRequestId')
  }
  return checked
}

export async function queryKnowledgeSource(
  context: KnowledgeMutationContext,
  scope: KnowledgeScope,
  source: KnowledgeSource
): Promise<unknown> {
  context.journal.assertCheckpoint(await context.publisher.manifest())
  await context.partitions.ensure(scope, false)
  return boundedKnowledgeResponse(checkKnowledgeSource(context.db, context.journal, scope, source))
}
