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
import {
  enforceAgentPeerSendGuard,
  enforceLocalCliPeerSafetyGuard,
  markPeerSendDelivered,
  resolvePeerCaller,
  type PeerSendGuardOutcome
} from './agent-peer-guard'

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
  // A restart's pending send resumes its saved operation, so the chat replays it, never takes it twice.
  const resumed = readCheckpoint(ctx.pendingMutationCheckpoint)
  if (ctx.pendingMutationCheckpoint !== undefined && !resumed) {
    // A checkpoint this host can't read may name an admitted operation; minting anew could send twice.
    throw unknownOutcome(mutation.requestId)
  }
  const admitted = await prepareTargetAndBody(ctx, request, resumed)
  const { target, body, peerGuard } = admitted
  const { sessionId } = target.chat
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (resumed) {
    if (agentSessionSendBodyFingerprint(sessionId, body) !== resumed.chat.fingerprint) {
      throw unknownOutcome(mutation.requestId)
    }
  } else {
    checkpoint(target)
  }
  ctx.markMutationEffectPossible?.()
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: agentSendCallerKey(mutation.callerFingerprint),
    admissionOnly: true,
    turn: {
      body,
      operationId: target.chat.operationId,
      expectedRuntimeFence: target.chat.fence,
      expectedEpoch: target.chat.epoch,
      delivery: request.now ? 'now' : 'queue',
      ...(peerGuard ? {} : { personsMessage: true as const })
    }
  })
  if (outcome.kind === 'refused' && OUTCOME_UNKNOWN_REFUSALS.has(outcome.refusal.code)) {
    // The chat can't say whether it took the message: keep the pending receipt for a replay.
    throw unknownOutcome(mutation.requestId)
  }
  const result: AgentSendResult =
    outcome.kind === 'refused'
      ? { status: 'refused', code: outcome.refusal.code, message: outcome.refusal.message }
      : {
          status: 'accepted',
          receipt: receiptOf(
            target,
            mutation.requestId,
            outcome.kind === 'queued' ? 'admitted_queued' : 'admitted_submitted',
            outcome.commandFingerprint
          )
        }
  if (result.status === 'accepted') {
    markPeerSendDelivered(peerGuard)
  }
  // Before anything else can fail: a later throw must not reopen an admitted send.
  record(result)
  return result
}

/** Chat refusals that leave open whether an earlier attempt was admitted. */
const OUTCOME_UNKNOWN_REFUSALS: ReadonlySet<string> = new Set([
  'agent_session_operation_unknown',
  'agent_session_ownership_unknown',
  'agent_session_journal_unreadable',
  'agent_session_owner_restart_failed'
])

/** Scopes the chat's operation ledger to this caller, so one caller can't exhaust another's. */
export function agentSendCallerKey(callerFingerprint: string): string {
  return `agent-send:${createHash('sha256').update(callerFingerprint).digest('hex').slice(0, 32)}`
}

function unknownOutcome(requestId: string): OrchestrationError {
  return new OrchestrationError(
    'operation_unknown',
    `Agent send ${requestId} may already have reached the chat; it was not sent again. Retry with the same request ID, or check the chat with \`orca agent read\`.`,
    { requestId }
  )
}

function buildMessageBody(
  text: string,
  peerGuard: PeerSendGuardOutcome | null
): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: peerGuard ? peerGuard.text : text }],
    ...(peerGuard ? { from: peerGuard.from } : {})
  }
}

async function prepareTargetAndBody(
  ctx: RpcContext,
  request: SendRequest,
  resumed: AgentSendCheckpoint | null
): Promise<{
  target: AgentSendCheckpoint
  body: AgentJournalMessageItem
  peerGuard: PeerSendGuardOutcome | null
}> {
  if (resumed) {
    if (resumed.peer) {
      const peerGuard: PeerSendGuardOutcome = {
        text: resumed.peer.text,
        from: resumed.peer.from,
        senderKey: resumed.peer.senderKey,
        targetOrcaSessionId: resumed.orcaSessionId
      }
      return { target: resumed, body: buildMessageBody(request.text, peerGuard), peerGuard }
    }
    const hasPeerEvidence = Boolean(
      ctx.orchestrationCompatibilityEvidence?.agentSessionId ||
      ctx.orchestrationCompatibilityEvidence?.terminalHandle ||
      ctx.orchestrationCompatibilityEvidence?.paneKey ||
      (ctx.caller?.kind === 'paired-device' && ctx.caller.agent === true)
    )
    if (!hasPeerEvidence) {
      return { target: resumed, body: buildMessageBody(request.text, null), peerGuard: null }
    }
    const resolved = await resolveAgentConversation(ctx.runtime, request.id)
    if (resolved.kind !== 'chat') {
      return { target: resumed, body: buildMessageBody(request.text, null), peerGuard: null }
    }
    const runningResumed = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
    const targetRecord = runningResumed.kind === 'here' ? runningResumed.record : resolved.record
    const peerCaller = resolvePeerCaller(ctx, resolved.store)
    const peerGuard = peerCaller
      ? await enforceAgentPeerSendGuard({
          caller: peerCaller,
          targetOrcaSessionId: resolved.orcaSessionId,
          targetRecord,
          text: request.text,
          steerNow: request.now,
          skipApprovalCheck: true
        })
      : null
    return { target: resumed, body: buildMessageBody(request.text, peerGuard), peerGuard }
  }

  const resolved = await resolveAgentConversation(ctx.runtime, request.id)
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent. This Orca host can't send to terminal agents by ID yet; message it with \`orca orchestration send\` to its terminal handle, which \`orca agent show\` lists. Nothing was sent.`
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
  const peerCaller = resolvePeerCaller(ctx, store)
  const peerGuard = peerCaller
    ? await enforceAgentPeerSendGuard({
        caller: peerCaller,
        targetOrcaSessionId: orcaSessionId,
        targetRecord: running.record,
        text: request.text,
        steerNow: request.now
      })
    : null
  if (!peerCaller) {
    await enforceLocalCliPeerSafetyGuard({
      ctx,
      targetOrcaSessionId: orcaSessionId,
      targetRecord: running.record,
      text: request.text,
      steerNow: request.now
    })
  }
  const body = buildMessageBody(request.text, peerGuard)
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  // Minted here on this host's clock: the chat admits only its own `<ms>-<hex>` operation shape.
  const operationId = mintAgentSessionOperationId(Date.now())
  const cursor = await (await host.journalReads(sessionId)).cursor()
  return {
    target: {
      v: 1,
      kind: 'chat',
      orcaSessionId,
      chat: {
        sessionId,
        operationId,
        fingerprint: agentSessionSendBodyFingerprint(sessionId, body),
        epoch: cursor.epoch,
        fence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence
      },
      ...(peerGuard
        ? { peer: { text: peerGuard.text, from: peerGuard.from, senderKey: peerGuard.senderKey } }
        : {})
    },
    body,
    peerGuard
  }
}

function receiptOf(
  target: AgentSendCheckpoint,
  requestId: string,
  delivery: AgentSendReceipt['delivery'],
  commandFingerprint: string
): AgentSendReceipt {
  return {
    v: 1,
    kind: 'chat',
    orcaSessionId: target.orcaSessionId,
    requestId,
    delivery,
    chat: { ...target.chat, commandFingerprint }
  }
}

function readCheckpoint(value: unknown): AgentSendCheckpoint | null {
  const parsed = agentSendCheckpointSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
