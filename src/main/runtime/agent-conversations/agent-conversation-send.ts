import { chatMoveNotice } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { createHash } from 'node:crypto'
import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentSendReceipt,
  type AgentSendResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import {
  agentSendCheckpointSchema,
  type AgentSendCheckpoint
} from '#shared/agent-conversations/agent-send-receipt-schema'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  isBareStructuredAgentSessionClearCommand,
  isBareStructuredAgentSessionCompactCommand
} from '#shared/agent-session/view/structured-agent-session-composer'
import { botFailureEnglish, type BotFailure } from '#shared/bots/core/bot-failure-copy'
import { structuredAgentSessionBlocksTooLarge } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { admitStoredAttachmentImages } from '../../bots/chats/bot-attachment-images'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { structuredAgentSessionCompactBody } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import { agentTriggeredStartRefusal } from '../agent-session/records/agent-triggered-start-refusal'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../orchestration/turn-delivery/send-agent-turn'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { resolveAgentConversation, terminalAgentSendRefusal } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type SendRequest = { id: string; text: string; now?: boolean; images?: readonly string[] }

const IMAGE_LABELS = {
  tooMany: 'groupImagesTooMany',
  tooLarge: 'groupImagesTooLarge',
  notStored: 'groupImageNotStored'
} as const

function imageRefusal(failure: BotFailure): Error {
  return new AgentConversationRefusal(
    CODES.unavailable,
    `${botFailureEnglish(failure).replace(/group message/gi, 'message')} Nothing was sent.`
  )
}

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
      ...(request.now ? { steerWithRunningTurnOptions: true } : { queueBehindFailure: true }),
      personsMessage: true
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

function textBody(text: string, images?: readonly string[]): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text },
      ...(images?.map((path) => ({ type: 'image-ref' as const, path })) ?? [])
    ]
  }
}

/** A lone `/compact` runs the chat's compaction, as the composer's does; `--now` still steers it in as text. */
function agentSendBody(
  canCompact: boolean,
  request: SendRequest,
  images?: readonly string[]
): AgentJournalMessageItem {
  return canCompact &&
    !request.now &&
    !images?.length &&
    isBareStructuredAgentSessionCompactCommand(request.text)
    ? structuredAgentSessionCompactBody()
    : textBody(request.text, images)
}

/** The body the checkpoint's fingerprint names, so a `/compact` admitted as text replays as text. */
function resumedBody(
  chat: AgentSendCheckpoint['chat'],
  text: string
): AgentJournalMessageItem | undefined {
  const bodies = chat.images?.length
    ? [textBody(text, chat.images)]
    : isBareStructuredAgentSessionCompactCommand(text)
      ? [textBody(text), structuredAgentSessionCompactBody()]
      : [textBody(text)]
  return bodies.find(
    (body) => agentSessionSendBodyFingerprint(chat.sessionId, body) === chat.fingerprint
  )
}

/** Resolves an agent ID to its current writable chat and enforces send eligibility before upload or send. */
export async function resolveAgentSendTarget(
  ctx: RpcContext,
  id: string,
  options?: { requireImages?: boolean }
) {
  const resolved = await resolveAgentConversation(ctx.runtime.parts.host, id)
  if (resolved.kind === 'terminal') {
    throw terminalAgentSendRefusal(resolved.orcaSessionId)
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
  if (running.record.chatMove) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `${chatMoveNotice(running.record.chatMove)} No message was sent.`
    )
  }
  const { sessionId } = running
  if (sessionId.startsWith('bot-group-')) {
    // As the chat's own send refuses: a group member speaks through its room, for its audience.
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} belongs to a bot group. The CLI can't send to bot group conversations. Open the group's conversation in Orca to send a message instead. Nothing was sent.`
    )
  }
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const writable = host.deps.store.requireWritableRecord(sessionId)
  if (options?.requireImages) {
    const acceptsImages =
      host.deps.agents.capabilities(writable.provider)?.imagePrompts === true &&
      (host.hasSession(sessionId) && host.deps.adapter.readOptions
        ? (await host.mutations.readOptions(sessionId)).acceptsImages !== false
        : true)
    if (!acceptsImages) {
      throw new AgentConversationRefusal(
        CODES.unavailable,
        `Agent ${orcaSessionId} doesn't accept images. Nothing was sent.`
      )
    }
  }
  return { orcaSessionId, sessionId, host, writable }
}

async function admitTarget(
  ctx: RpcContext,
  request: SendRequest
): Promise<{ target: AgentSendCheckpoint; body: AgentJournalMessageItem }> {
  const hasImages = (request.images?.length ?? 0) > 0
  const { orcaSessionId, sessionId, host, writable } = await resolveAgentSendTarget(
    ctx,
    request.id,
    { requireImages: hasImages }
  )
  if (isBareStructuredAgentSessionClearCommand(request.text, writable.provider)) {
    const command = request.text.trimEnd().toLowerCase()
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `\`orca agent send\` can't run ${command} on a chat. Clear the conversation in Orca instead. Nothing was sent.`
    )
  }
  const canCompact = host.deps.agents.capabilities(writable.provider)?.compact === true
  if (
    hasImages &&
    canCompact &&
    !request.now &&
    isBareStructuredAgentSessionCompactCommand(request.text)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      '`/compact` cannot be sent with `--image`. Nothing was sent.'
    )
  }
  // Only a chat's agent names its session; a person at a terminal may start the distro.
  const refusal =
    ctx.orchestrationCompatibilityEvidence?.agentSessionId === undefined
      ? null
      : await agentTriggeredStartRefusal(host, sessionId)
  if (refusal) {
    throw new AgentConversationRefusal(CODES.unavailable, `${refusal} Nothing was sent.`)
  }
  let images: string[] | undefined
  if (hasImages) {
    const store = getAgentSessionAttachmentStore()
    if (!store) {
      throw new AgentConversationRefusal(
        CODES.unavailable,
        'Chat attachments are not available on this host. Nothing was sent.'
      )
    }
    const admitted = await admitStoredAttachmentImages(
      store,
      request.images!,
      IMAGE_LABELS,
      imageRefusal
    )
    for (const { path } of admitted) {
      if (!(await store.claimingSessions(path)).includes(sessionId)) {
        throw new AgentConversationRefusal(
          CODES.unavailable,
          'Only images uploaded for this chat can be sent. Nothing was sent.'
        )
      }
    }
    images = admitted.map(({ path }) => path)
  }
  // Minted here on this host's clock: the chat admits only its own `<ms>-<hex>` operation shape.
  const operationId = mintAgentSessionOperationId(Date.now())
  const cursor = await (await host.journalReads(sessionId)).cursor()
  const body = agentSendBody(canCompact, request, images)
  if (hasImages && structuredAgentSessionBlocksTooLarge(body.blocks)) {
    throw new OrchestrationError('invalid_argument', 'Message is too large. Nothing was sent.')
  }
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
        ...(images ? { images } : {})
      }
    },
    body
  }
}

function receiptOf(
  target: AgentSendCheckpoint,
  requestId: string,
  delivery: AgentSendReceipt['delivery'],
  commandFingerprint: string
): AgentSendReceipt {
  const { images: _images, ...chat } = target.chat
  return {
    v: 1,
    kind: 'chat',
    orcaSessionId: target.orcaSessionId,
    requestId,
    delivery,
    chat: { ...chat, commandFingerprint }
  }
}

function readCheckpoint(value: unknown): AgentSendCheckpoint | null {
  const parsed = agentSendCheckpointSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
