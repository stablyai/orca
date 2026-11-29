import { createHash } from 'node:crypto'
import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentSendReceipt,
  type AgentSendResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import {
  agentSendCheckpointSchema,
  type AgentSendCheckpoint
} from '../../../shared/agent-conversations/agent-send-receipt-schema'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../orchestration/turn-delivery/send-agent-turn'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type SendRequest = { id: string; text: string; now?: boolean }

/** `orca agent send`: one message into the chat an Orca session ID names, on this host, answered
 *  at admission with a receipt `agent wait` judges. Terminals are refused before any wake or write. */
export async function sendToAgentConversation(
  ctx: RpcContext,
  request: SendRequest
): Promise<AgentSendResult> {
  const mutation = ctx.orchestrationMutation
  const checkpoint = ctx.checkpointMutationReceipt
  const record = ctx.recordMutationReceipt
  if (!mutation || !checkpoint || !record) {
    // Without a request ID there is no receipt to wait on and no safe retry.
    throw new AgentConversationRefusal(
      CODES.sendUnkeyed,
      'This client sent `agent send` without a request ID, so Orca did not send it. Use the Orca CLI. Nothing was sent.'
    )
  }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: request.text }]
  }
  // A restart's pending send resumes its saved operation, so the chat replays it, never takes it twice.
  const resumed = readCheckpoint(ctx.pendingMutationCheckpoint)
  const target = resumed ?? (await admitTarget(ctx, request.id, body))
  const { sessionId } = target.chat
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (resumed) {
    if (agentSessionSendBodyFingerprint(sessionId, body) !== resumed.chat.fingerprint) {
      throw new OrchestrationError(
        'operation_unknown',
        `Agent send ${mutation.requestId} may already have reached the chat; it was not sent again.`,
        { requestId: mutation.requestId }
      )
    }
  } else {
    checkpoint(target)
  }
  ctx.markMutationEffectPossible?.()
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: `agent-send:${createHash('sha256').update(mutation.callerFingerprint).digest('hex').slice(0, 32)}`,
    admissionOnly: true,
    turn: {
      body,
      operationId: target.chat.operationId,
      expectedRuntimeFence: target.chat.fence,
      delivery: request.now ? 'now' : 'queue'
    }
  })
  const result: AgentSendResult =
    outcome.kind === 'refused'
      ? { status: 'refused', code: outcome.refusal.code, message: outcome.refusal.message }
      : {
          status: 'accepted',
          receipt: receiptOf(
            target,
            mutation.requestId,
            outcome.kind === 'queued' ? 'admitted_queued' : 'admitted_submitted'
          )
        }
  // Before anything else can fail: a later throw must not reopen an admitted send.
  record(result)
  return result
}

async function admitTarget(
  ctx: RpcContext,
  id: string,
  body: AgentJournalMessageItem
): Promise<AgentSendCheckpoint> {
  const resolved = await resolveAgentConversation(ctx.runtime, id)
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent. This Orca host can't send to terminal agents by ID yet; use \`orca terminal send\` on its terminal from \`orca agent show\`. Nothing was sent.`
    )
  }
  const { record, store, orcaSessionId } = resolved
  requireStructuredAgentAudience(ctx, record.provider)
  // The session that continues the conversation now; the receipt names it, never a later one.
  const running = resolveLineageRunningSession(store, record.sessionId)
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} runs on another host. Send to it there, or add \`--environment <host>\`. Nothing was sent.`
    )
  }
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear. Open the agent in Orca and try again. Nothing was sent.`
    )
  }
  const { sessionId } = running
  if (sessionId.startsWith('bot-group-')) {
    // As the chat's own send refuses: a group member speaks through its room, for its audience.
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} belongs to a bot group. Send through the group's conversation instead. Nothing was sent.`
    )
  }
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  // Minted here on this host's clock: the chat admits only its own `<ms>-<hex>` operation shape.
  const operationId = mintAgentSessionOperationId(Date.now())
  const window = await (
    await host.journalReads(sessionId)
  ).operationWindow({
    operationIds: [operationId],
    throughAnchoredTurns: true,
    withoutToolOutput: true
  })
  return {
    v: 1,
    kind: 'chat',
    orcaSessionId,
    chat: {
      sessionId,
      operationId,
      fingerprint: agentSessionSendBodyFingerprint(sessionId, body),
      epoch: window.snapshot.cursor.epoch,
      fence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence
    }
  }
}

function receiptOf(
  target: AgentSendCheckpoint,
  requestId: string,
  delivery: AgentSendReceipt['delivery']
): AgentSendReceipt {
  return {
    v: 1,
    kind: 'chat',
    orcaSessionId: target.orcaSessionId,
    requestId,
    delivery,
    chat: target.chat
  }
}

function readCheckpoint(value: unknown): AgentSendCheckpoint | null {
  const parsed = agentSendCheckpointSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
