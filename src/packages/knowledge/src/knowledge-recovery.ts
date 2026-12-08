import {
  knowledgeRecoverySchema,
  type KnowledgeRecovery
} from '../../../shared/knowledge/knowledge-recovery'
import {
  knowledgePublicationReceiptSchema,
  type KnowledgePublicationReceipt
} from '../../../shared/knowledge/knowledge-publication'
import { sameKnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import {
  checkpointKnowledgeMutation,
  type KnowledgeMutationAccess,
  type KnowledgeMutationContext
} from './knowledge-mutation-publisher'
import { knowledgePublicationRecord } from './knowledge-publication-records'
import { knowledgeDigest } from './knowledge-record-codec'

function history(
  input: Extract<KnowledgeRecovery, { operation: 'history' }>,
  context: KnowledgeMutationContext,
  access: KnowledgeMutationAccess
): unknown {
  const scope =
    access.scope.visibility === 'private' ? 'private' : `conversations/${access.scope.sessionId}`
  const filter = input.id
    ? " AND EXISTS (SELECT 1 FROM json_each(plan,'$.items') item WHERE json_extract(item.value,'$.id')=?)"
    : ''
  const args = input.id ? [scope, input.id] : [scope]
  const maximum = Number(
    context.db
      .prepare(
        `SELECT COALESCE(MAX(sequence),0) AS maximum FROM publications WHERE scope=?${filter}`
      )
      .get(...args)?.maximum
  )
  const snapshot = input.snapshotSequence ?? maximum
  if (!Number.isSafeInteger(snapshot) || snapshot > maximum) {
    throw new Error('Knowledge history snapshot is unavailable')
  }
  const rows = context.db
    .prepare(
      `SELECT sequence,receipt FROM publications WHERE scope=?${filter} AND sequence<=? AND sequence<? ORDER BY sequence DESC LIMIT ?`
    )
    .all(...args, snapshot, input.beforeSequence ?? Number.MAX_SAFE_INTEGER, input.limit + 1)
  const receipts: KnowledgePublicationReceipt[] = []
  let bytes = 0
  let lastSequence: number | null = null
  for (const row of rows.slice(0, input.limit)) {
    const receipt = knowledgePublicationReceiptSchema.parse(JSON.parse(String(row.receipt)))
    const entry = {
      requestId: receipt.requestId,
      operation: receipt.operation,
      state: receipt.state,
      at: receipt.at,
      agentId: receipt.agentId,
      items: (receipt.items ?? []).filter((item) => !input.id || item.id === input.id),
      git: receipt.git
    }
    const size = Buffer.byteLength(JSON.stringify(entry))
    if (bytes + size > 22 * 1024) {
      break
    }
    bytes += size
    receipts.push(entry)
    lastSequence = Number(row.sequence)
  }
  if (rows.length && !receipts.length) {
    throw new Error('Knowledge history entry exceeds its response budget; filter by record ID')
  }
  return {
    receipts,
    snapshotSequence: snapshot,
    nextBeforeSequence: rows.length > receipts.length ? lastSequence : null
  }
}

export async function recoverKnowledgeMutation(
  value: KnowledgeRecovery,
  context: KnowledgeMutationContext,
  access: KnowledgeMutationAccess
): Promise<unknown> {
  const input = knowledgeRecoverySchema.parse(value)
  if (input.operation === 'history') {
    return history(input, context, access)
  }
  const mutation = context.journal.mutation(input.requestId)
  if (!mutation || !sameKnowledgeScope(mutation.plan.scope, access.scope)) {
    throw new Error('Knowledge publication is unavailable in this partition')
  }
  if (input.operation === 'resume') {
    if (input.expectedVaultId !== mutation.plan.before.vaultId) {
      throw new Error('Knowledge resume targets a different configured vault')
    }
    return checkpointKnowledgeMutation(
      context,
      await context.publisher.resume(input.requestId, access.scope, access.assertCurrent),
      access
    )
  }
  if (input.view === 'receipt') {
    if (Buffer.byteLength(JSON.stringify(mutation.receipt)) > 24 * 1024) {
      const { impact: _impact, ...receipt } = mutation.receipt
      return { ...receipt, impactOmitted: true }
    }
    return mutation.receipt
  }
  let path: string | null = null
  let encoded: string | null = null
  if (input.view === 'displaced') {
    const displaced = context.journal.displaced(input.requestId)
    path = displaced?.path ?? null
    encoded = displaced?.bytesBase64 ?? null
    if (
      input.recordId &&
      path !== knowledgePublicationRecord(mutation.plan, input.recordId).change.path
    ) {
      return { displaced: null }
    }
  } else {
    if (!input.recordId) {
      throw new Error('Knowledge before/proposed recovery requires a record ID')
    }
    const { change } = knowledgePublicationRecord(mutation.plan, input.recordId)
    path = change.path
    encoded = input.view === 'before' ? change.beforeBytesBase64 : change.bytesBase64
  }
  if (encoded === null) {
    return { view: input.view, path, bytesBase64: null, nextOffset: null }
  }
  const bytes = Buffer.from(encoded, 'base64')
  const hash = knowledgeDigest(bytes)
  if (
    (input.offset > 0 && !input.expectedHash) ||
    (input.expectedHash && !hash.startsWith(input.expectedHash))
  ) {
    throw new Error('Knowledge recovery bytes changed or paging lacks its observed hash')
  }
  if (input.offset > bytes.length) {
    throw new Error('Knowledge recovery offset exceeds the retained material')
  }
  return {
    view: input.view,
    path,
    hash,
    byteLength: bytes.length,
    offset: input.offset,
    bytesBase64: bytes.subarray(input.offset, input.offset + input.maxBytes).toString('base64'),
    nextOffset: input.offset + input.maxBytes < bytes.length ? input.offset + input.maxBytes : null
  }
}
