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
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  isBareStructuredAgentSessionClearCommand,
  isBareStructuredAgentSessionCompactCommand
} from '../../../shared/agent-session/view/structured-agent-session-composer'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isStructuredAgentSessionCommandTurnId } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionCompactBody } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { agentMessageSender } from '../orchestration/mailbox/senders/agent-message-sender'
import { sendAgentTurn } from '../orchestration/turn-delivery/send-agent-turn'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type SendRequest = { id: string; text: string; now?: boolean; steer?: true }

/** `orca agent send` and `steer`: one message into the chat an Orca session ID names, on this host, answered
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
      `This client sent \`agent ${request.steer ? 'steer' : 'send'}\` without a request ID, so Orca did not send it. Use the Orca CLI. Nothing was sent.`
    )
  }
  // A restart's pending send resumes its saved operation, so the chat replays it, never takes it twice.
  const resumed = readCheckpoint(ctx.pendingMutationCheckpoint)
  if (ctx.pendingMutationCheckpoint !== undefined && !resumed) {
    // A checkpoint this host can't read may name an admitted operation; minting anew could send twice.
    throw unknownOutcome(mutation.requestId)
  }
  const { target, body } = resumed
    ? { target: resumed, body: resumedBody(resumed.chat, request.text) }
    : await admitTarget(ctx, request)
  const { sessionId } = target.chat
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (!body) {
    throw unknownOutcome(mutation.requestId)
  }
  if (!resumed) {
    checkpoint(target)
  }
  ctx.markMutationEffectPossible?.()
  const from = request.steer ? callingChatSource(ctx) : undefined
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: agentSendCallerKey(mutation.callerFingerprint),
    admissionOnly: true,
    turn: {
      // Outside the fingerprint, so a resumed send adds it again.
      body: from ? { ...body, from } : body,
      operationId: target.chat.operationId,
      expectedRuntimeFence: target.chat.fence,
      expectedEpoch: target.chat.epoch,
      delivery: request.now || request.steer ? 'now' : 'queue',
      ...(target.chat.liveTurnId ? { liveTurnId: target.chat.liveTurnId } : {}),
      ...(from ? {} : { personsMessage: true as const })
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

function textBody(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

/** A lone `/compact` runs the chat's compaction, as the composer's does; `--now` and `steer` send it as text. */
function agentSendBody(canCompact: boolean, request: SendRequest): AgentJournalMessageItem {
  return canCompact &&
    !request.now &&
    !request.steer &&
    isBareStructuredAgentSessionCompactCommand(request.text)
    ? structuredAgentSessionCompactBody()
    : textBody(request.text)
}

/** The body the checkpoint's fingerprint names, so a `/compact` admitted as text replays as text. */
function resumedBody(
  chat: AgentSendCheckpoint['chat'],
  text: string
): AgentJournalMessageItem | undefined {
  const bodies = isBareStructuredAgentSessionCompactCommand(text)
    ? [textBody(text), structuredAgentSessionCompactBody()]
    : [textBody(text)]
  return bodies.find(
    (body) => agentSessionSendBodyFingerprint(chat.sessionId, body) === chat.fingerprint
  )
}

async function admitTarget(
  ctx: RpcContext,
  request: SendRequest
): Promise<{ target: AgentSendCheckpoint; body: AgentJournalMessageItem }> {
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
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const writable = host.deps.store.requireWritableRecord(sessionId)
  if (isBareStructuredAgentSessionClearCommand(request.text, writable.provider)) {
    const command = request.text.trimEnd().toLowerCase()
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `\`orca agent ${request.steer ? 'steer' : 'send'}\` can't run ${command} on a chat. Clear the conversation in Orca instead. Nothing was sent.`
    )
  }
  const liveTurnId = request.steer
    ? await requireSteerableTurn(host, sessionId, orcaSessionId, writable.provider)
    : undefined
  // Minted here on this host's clock: the chat admits only its own `<ms>-<hex>` operation shape.
  const operationId = mintAgentSessionOperationId(Date.now())
  const cursor = await (await host.journalReads(sessionId)).cursor()
  const body = agentSendBody(
    host.deps.agents.capabilities(writable.provider)?.compact === true,
    request
  )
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
        fence: writable.lease.runtimeFence,
        ...(liveTurnId ? { liveTurnId } : {})
      }
    },
    body
  }
}

/** A chat's own steer, named by the session the host verified for this request; a shell, a terminal
 *  agent and a paired client name none, so theirs stays the person's. `send` is left as it was. */
function callingChatSource(ctx: RpcContext): AgentMessageSource | undefined {
  const caller = ctx.orchestrationCaller
  if (!caller || caller.kind === 'peer') {
    return undefined
  }
  const { runtime } = ctx
  const sender = agentMessageSender(
    caller.address,
    runtime.getOrchestrationDb(),
    (party, reported) => runtime.orchestrationSenderNames.snapshotOf(party, reported)
  )
  // No orchestration record: a steer is not mail or a Task.
  return { kind: 'agent', senders: [sender], orchestration: null }
}

/** The running turn `agent steer` may join, refused before anything could start or cancel one. */
async function requireSteerableTurn(
  host: StructuredAgentSessionHost,
  sessionId: string,
  orcaSessionId: string,
  provider: StructuredAgentId
): Promise<string> {
  const refusal = (
    code: typeof CODES.steerNotRunning | typeof CODES.steerUnsupported,
    why: string
  ) => new AgentConversationRefusal(code, `Agent ${orcaSessionId} ${why} Nothing was sent.`)
  const work = await host.currentWork(sessionId)
  const turnId = work?.activeTurnId() ?? null
  if (turnId === null || isStructuredAgentSessionCommandTurnId(turnId)) {
    throw refusal(
      CODES.steerNotRunning,
      'has no running turn to steer. Use `orca agent send` to start or queue one.'
    )
  }
  if (work?.hasActionablePrompt()) {
    throw refusal(
      CODES.steerNotRunning,
      'is waiting for a person to answer before it can continue.'
    )
  }
  // The same test mail uses: `queue` steering means joining a turn cancels its prompt.
  const steering =
    host.deps.adapter.steeringMode?.(sessionId) ?? host.deps.agents.capabilities(provider)?.steering
  if (steering !== 'inject') {
    throw refusal(
      CODES.steerUnsupported,
      "can't take a message into its running turn without cancelling that turn. Use `orca agent send` to queue it."
    )
  }
  return turnId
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
