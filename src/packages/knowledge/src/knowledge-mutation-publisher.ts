import { assertKnowledgeSourcePredecessor } from './knowledge-source'
import type { KnowledgeSource } from '../../../shared/knowledge/knowledge-source'
import { knowledgeRecordEvidence } from './knowledge-annotations'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { sameKnowledgeScope, type KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { PreparedKnowledgePublication } from '../../../shared/knowledge/knowledge-mutation'
import type {
  KnowledgePublication,
  KnowledgePublicationReceipt
} from '../../../shared/knowledge/knowledge-publication'
import type { KnowledgeCatalog } from './knowledge-catalog'
import type { KnowledgePublicationJournal } from './knowledge-publication-journal'
import type { KnowledgePublisher } from './knowledge-publisher'
import type { KnowledgePartitions } from './knowledge-partitions'
import type { KnowledgeGitOutbox } from './knowledge-git-outbox'
import { readKnowledgeFile } from './knowledge-files'
import { decodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import { resolveKnowledgeEvidence } from './knowledge-evidence'
import { knowledgePageBudget } from './knowledge-page-budget'
import { knowledgePublicationReceiptSchema } from '../../../shared/knowledge/knowledge-publication'

export type KnowledgeMutationContext = {
  root: string
  db: SyncDatabase
  journal: KnowledgePublicationJournal
  publisher: KnowledgePublisher
  partitions: KnowledgePartitions
  git: KnowledgeGitOutbox
}
export type KnowledgeMutationAccess = {
  agentId: string
  scope: KnowledgeScope
  assertCurrent: () => void
}

export async function checkpointKnowledgeMutation(
  context: KnowledgeMutationContext,
  receipt: KnowledgePublicationReceipt,
  access: KnowledgeMutationAccess
): Promise<KnowledgePublicationReceipt> {
  if (receipt.state === 'published') {
    await context.git.drain(access.assertCurrent)
  }
  return context.journal.mutation(receipt.requestId)?.receipt ?? receipt
}

export async function publishKnowledgeMutation(
  context: KnowledgeMutationContext,
  requestId: string,
  operation: string,
  payload: unknown,
  expectedVaultId: string | undefined,
  access: KnowledgeMutationAccess,
  readCatalog: () => Promise<KnowledgeCatalog>,
  prepare: (catalog: KnowledgeCatalog, now: string) => Promise<PreparedKnowledgePublication>,
  binding?: { source?: KnowledgeSource; expectedPreviousRequestId?: string }
): Promise<KnowledgePublicationReceipt> {
  const payloadHash = knowledgeDigest(JSON.stringify(payload))
  const existing = context.journal.mutation(requestId)
  if (existing) {
    if (
      existing.plan.operation !== operation ||
      existing.plan.payloadHash !== payloadHash ||
      !sameKnowledgeScope(existing.plan.scope, access.scope) ||
      existing.plan.agentId !== access.agentId
    ) {
      throw new Error('Knowledge request ID was reused with different input or authority')
    }
    if (expectedVaultId && existing.plan.before.vaultId !== expectedVaultId) {
      throw new Error('Knowledge write targets a different configured vault')
    }
    return checkpointKnowledgeMutation(
      context,
      await context.publisher.resume(requestId, access.scope, access.assertCurrent),
      access
    )
  }
  const before = await context.publisher.manifest()
  if (expectedVaultId && expectedVaultId !== before.vaultId) {
    throw new Error('Knowledge write targets a different configured vault')
  }
  if (binding?.source) {
    context.journal.assertCheckpoint(before)
    await context.partitions.ensure(access.scope, false)
    const checked = assertKnowledgeSourcePredecessor(context.db, context.journal, {
      ...binding,
      scope: access.scope
    })
    if (checked?.state === 'unchanged') {
      return checked.receipt!
    }
  }
  const catalog = await readCatalog()
  const now = new Date().toISOString()
  const prepared = await prepare(catalog, now)
  const prefix =
    access.scope.visibility === 'private' ? 'private' : `conversations/${access.scope.sessionId}`
  if (['save_page', 'edit_body', 'merge', 'extract_section', 'publish_batch'].includes(operation)) {
    const changes = prepared.changes
      .filter((change) => !change.blob && change.path.endsWith('.md'))
      .map((change) => ({
        before: change.beforeBytesBase64
          ? decodeKnowledgeRecord(
              change.path.slice(prefix.length + 1),
              Buffer.from(change.beforeBytesBase64, 'base64')
            )
          : undefined,
        after: decodeKnowledgeRecord(
          change.path.slice(prefix.length + 1),
          Buffer.from(change.bytesBase64, 'base64')
        )
      }))
    const budget = knowledgePageBudget(changes, catalog, context.journal.guards(access.scope))
    if (budget) {
      return knowledgePublicationReceiptSchema.parse({
        requestId,
        operation,
        state: 'rejected',
        at: now,
        agentId: access.agentId,
        budget,
        message:
          'Nothing was saved: page growth exceeds its body budget. Move a whole section to a new or connected page; do not truncate content. Same-size or smaller bodies are allowed.',
        git: { state: 'unavailable', message: 'No publication was accepted.' }
      })
    }
  }
  const scopeRoot =
    access.scope.visibility === 'private'
      ? join(context.root, 'private')
      : join(context.root, 'conversations', access.scope.sessionId)
  const retained = new Map(
    prepared.changes
      .filter((change) => !change.blob)
      .map((change) => [
        change.path.slice(prefix.length + 1),
        Buffer.from(change.bytesBase64, 'base64')
      ])
  )
  for (const change of prepared.changes.filter((item) => !item.blob && item.path.endsWith('.md'))) {
    const record = decodeKnowledgeRecord(
      change.path.slice(prefix.length + 1),
      Buffer.from(change.bytesBase64, 'base64')
    )
    if (record.metadata.lifecycle !== 'active') {
      continue
    }
    for (const citation of knowledgeRecordEvidence(record.metadata)) {
      await resolveKnowledgeEvidence(scopeRoot, citation, retained)
    }
  }
  const original = await readKnowledgeFile(context.root, 'vault.json', 64 * 1024)
  await context.partitions.ensure(access.scope, true)
  const after = { ...before, generation: before.generation + 1, publicationId: randomUUID() }
  const plan: KnowledgePublication = {
    requestId,
    operation,
    payloadHash,
    agentId: access.agentId,
    scope: access.scope,
    ...binding,
    before,
    after,
    ...prepared,
    changes: [
      ...prepared.changes,
      {
        path: 'vault.json',
        beforeHash: knowledgeDigest(original),
        beforeBytesBase64: original.toString('base64'),
        bytesBase64: Buffer.from(JSON.stringify(after)).toString('base64')
      }
    ]
  }
  return checkpointKnowledgeMutation(
    context,
    await context.publisher.publish(plan, access.assertCurrent, now),
    access
  )
}
