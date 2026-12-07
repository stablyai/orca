import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from '../bots/bot-chat-session'
import { knowledgeDigest } from './knowledge-record-codec'

export async function knowledgeSessionIndexBasis(
  runtime: OrcaRuntimeService,
  record: AgentSessionConversationView,
  signal?: AbortSignal
) {
  const host = await requireStructuredHost(runtime)
  const context = await (await host.journalReads(record.sessionId)).promptContext({ signal })
  signal?.throwIfAborted()
  return {
    contextKey: knowledgeDigest(
      JSON.stringify([
        record.sessionId,
        record.createdAt,
        record.providerContextBoundary?.operationId ?? null,
        context.epoch,
        context.compaction?.itemId ?? null
      ])
    ),
    at:
      context.first || context.compaction
        ? Math.max(
            context.first?.observedAt ?? 0,
            record.providerContextBoundary?.clearedAt ?? 0,
            context.compaction?.observedAt ?? 0
          )
        : 0,
    initialContext: record.providerContextBoundary === undefined && context.compaction === null
  }
}

export async function assertKnowledgeSessionIndexCurrent(
  runtime: OrcaRuntimeService,
  sessionId: string,
  contextKey: string,
  signal?: AbortSignal
): Promise<void> {
  const record = readAgentSessionRecordStore()?.getRecord(sessionId)
  if (
    !record ||
    (await knowledgeSessionIndexBasis(runtime, record, signal)).contextKey !== contextKey
  ) {
    throw new Error('Knowledge session context boundary changed before delivery')
  }
}
