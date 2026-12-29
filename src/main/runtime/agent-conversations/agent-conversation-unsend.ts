import type {
  AgentSendChatTarget,
  AgentUnsendResult,
  AgentWaitVerdict
} from '#shared/agent-conversations/agent-conversation-contracts'
import { agentSendResultSchema } from '#shared/agent-conversations/agent-send-receipt-schema'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { observeStructuredSend } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { RpcContext } from '../rpc/core'
import { requireInstalledStructuredHost } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { agentSendCallerKey } from './agent-conversation-send'
import { readAgentSendVerdict } from './agent-conversation-wait-verdict'

/** `orca agent unsend`: removes the caller's own still-queued `agent send` card, by its request ID. */
export async function unsendToAgentConversation(
  ctx: RpcContext,
  request: { requestId: string }
): Promise<AgentUnsendResult> {
  const { requestId } = request
  const unknown = (reason: string, orcaSessionId?: string): AgentUnsendResult => ({
    status: 'unknown',
    requestId,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    reason
  })
  const db = ctx.runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  if (!db) {
    return unknown('receipt_unavailable')
  }
  const callerFingerprint =
    ctx.authenticatedCallerFingerprint ?? db.mutationReceipts.getLocalMutationCallerFingerprint()
  if (!callerFingerprint) {
    return unknown('receipt_unavailable')
  }
  const row = db.mutationReceipts.getMutationReceipt(callerFingerprint, requestId)
  if (!row || row.method !== 'agent.send') {
    return unknown('receipt_unavailable')
  }
  if (row.state !== 'completed') {
    return unknown('admission_unknown')
  }
  const stored = agentSendResultSchema.safeParse(parseJson(row.receipt))
  if (!stored.success) {
    return unknown('receipt_unreadable')
  }
  if (stored.data.status === 'refused') {
    return unknown('send_refused')
  }
  const { orcaSessionId, chat } = stored.data.receipt
  const host = await requireInstalledStructuredHost(ctx, chat.sessionId).catch(() => null)
  if (!host) {
    return unknown('chat_unavailable', orcaSessionId)
  }
  let observed
  try {
    observed = await observeStructuredSend(
      host,
      { sessionId: chat.sessionId, clientMessageId: chat.operationId },
      { throughAnchoredTurns: true, withoutToolOutput: true, sendTurnEvidence: true },
      ctx.signal ? { signal: ctx.signal } : undefined
    )
  } catch {
    return unknown('unread', orcaSessionId)
  }
  if (observed.journal.cursor.epoch !== chat.epoch) {
    return unknown('context_replaced', orcaSessionId)
  }
  if (observed.card) {
    if (agentSessionSendBodyFingerprint(chat.sessionId, observed.card.body) !== chat.fingerprint) {
      return unknown('edited', orcaSessionId)
    }
    const removed = await removeQueuedCard(host, chat, callerFingerprint)
    if (removed === 'removed') {
      return { status: 'removed', requestId, orcaSessionId }
    }
    if (removed !== 'disposed') {
      return unknown(removed, orcaSessionId)
    }
  }
  const verdict = await readAgentSendVerdict(host, chat, false, ctx.signal).catch(
    (): AgentWaitVerdict => ({ status: 'unproven', reason: 'unread' })
  )
  return classifyVerdict(verdict, requestId, orcaSessionId)
}

type RemoveQueuedCardResult = 'removed' | 'already_started' | 'disposed' | string

async function removeQueuedCard(
  host: Awaited<ReturnType<typeof requireInstalledStructuredHost>>,
  chat: AgentSendChatTarget,
  callerFingerprint: string
): Promise<RemoveQueuedCardResult> {
  let expectedRuntimeFence: number
  try {
    expectedRuntimeFence = host.deps.store.requireWritableRecord(chat.sessionId).lease.runtimeFence
  } catch {
    return 'chat_unavailable'
  }
  const { sessionId, operationId: messageId } = chat
  const result = await host.queued.queuedMessageDelete(
    { callerKey: agentSendCallerKey(callerFingerprint) },
    {
      messageId,
      expectedBodyFingerprint: chat.fingerprint,
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessageDelete',
          sessionId,
          fields: { messageId }
        })
      }
    }
  )
  if (!result.ok) {
    return result.refusal.message === 'The queued message was edited; it was not removed.'
      ? 'edited'
      : result.refusal.code
  }
  if (result.value.deleted) {
    return 'removed'
  }
  // Another caller or an earlier unsend already removed it; the journal says where it went.
  return 'disposed'
}

function classifyVerdict(
  verdict: AgentWaitVerdict,
  requestId: string,
  orcaSessionId: string
): AgentUnsendResult {
  switch (verdict.status) {
    case 'done':
      return { status: 'already_finished', requestId, orcaSessionId }
    case 'timed_out':
      return verdict.stage === 'turn_running'
        ? { status: 'already_started', requestId, orcaSessionId }
        : { status: 'unknown', requestId, orcaSessionId, reason: verdict.stage }
    case 'unproven':
      return verdict.reason === 'removed'
        ? { status: 'removed', requestId, orcaSessionId }
        : { status: 'unknown', requestId, orcaSessionId, reason: verdict.reason }
    case 'fenced':
      return { status: 'unknown', requestId, orcaSessionId, reason: verdict.reason }
    case 'refused':
      return { status: 'unknown', requestId, orcaSessionId, reason: verdict.reason }
  }
}

function parseJson(value: string | null): unknown {
  if (!value) {
    return null
  }
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}
