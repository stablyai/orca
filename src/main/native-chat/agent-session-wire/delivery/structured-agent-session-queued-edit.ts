import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type {
  AgentSessionQueuedMessageEditHoldParams,
  AgentSessionQueuedMessageEditHoldResult,
  AgentSessionQueuedMessageUpdateResult
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { queuedMessageEditableText } from '../../../../shared/native-chat/input/queued-messages/queued-message-edit'
import {
  botItemMailOwner,
  isBotItemMailSource,
  type BotItemOwner
} from '../../../../shared/bots/bot-item-owner'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import {
  queuedMessageUpdateDecision,
  type QueuedMessageUpdate
} from '../../agent-session-journal/queued-messages/queued-message-update'
import { isAgentSessionAttachmentExpiredError } from '../../agent-session-attachments/agent-session-attachment-claims'
import { agentSessionAttachmentExpiredRefusal } from '../operations/structured-agent-session-turns'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { MutationPlan } from '../operations/structured-agent-session-mutation-plans'
import { mutateQueued } from './structured-agent-session-queued-mutations'
import { queuedMessagesPublishedBytesRefusal } from './structured-agent-session-queued-published-bytes'
// Save compares body fingerprints without changing card identity/order; edit leases block automatic delivery.

/** Editing sends nothing and needs no send admission; compare-and-set handles same-ID retries. */
export async function updateQueuedStructuredAgentMessage(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: QueuedMessageUpdate & {
    envelope: AgentSessionMutationEnvelope
    /** Host-local queued-image capability. */
    queuedImageCards?: boolean
    /** Resolves owning bot for a legacy item-mail card missing `from.orchestration.itemOwner`. */
    resolveLegacyItemOwner?: (from: AgentMessageSource | undefined) => Promise<BotItemOwner | null>
  }
): Promise<AgentSessionMutationResult<AgentSessionQueuedMessageUpdateResult>> {
  // Host-resolved attribution/typist stamps are not the client's edit: kept out of the operation's fingerprint.
  const { envelope, queuedImageCards, typedBy, itemOwner, resolveLegacyItemOwner, ...fields } =
    params
  const baseUpdate = {
    ...fields,
    ...(typedBy ? { typedBy } : {}),
    ...(itemOwner ? { itemOwner } : {})
  }
  // Resolve legacy owner outside session serialization so a cold lookup never blocks sends or queue mutations.
  let preResolvedFromJson: string | null = null
  let preResolvedOwner: BotItemOwner | null = null
  if (!itemOwner && resolveLegacyItemOwner) {
    const preExisting = await Promise.resolve(
      context.sessions.get(envelope.sessionId)?.journal.queuedMessages.get(fields.messageId)
    ).catch(() => null)
    if (
      preExisting &&
      !preExisting.body.itemOwner &&
      isBotItemMailSource(preExisting.body.from) &&
      !botItemMailOwner(preExisting.body.from) &&
      queuedMessageUpdateDecision(
        preExisting,
        envelope.sessionId,
        baseUpdate,
        queuedImageCards !== false
      ).status === 'ready'
    ) {
      preResolvedFromJson = JSON.stringify(preExisting.body.from)
      preResolvedOwner = await resolveLegacyItemOwner(preExisting.body.from).catch(() => null)
    }
  }
  const plan: MutationPlan<AgentSessionQueuedMessageUpdateResult> = {
    method: 'agentSession.queuedMessageUpdate',
    fields,
    conversationWrite: true,
    run: async (ctx) => {
      const queued = ctx.journal.queuedMessages
      const existing = await Promise.resolve(queued.get(fields.messageId))
      let decision = queuedMessageUpdateDecision(
        existing,
        ctx.sessionId,
        baseUpdate,
        queuedImageCards !== false
      )
      if (decision.status === 'unchanged') {
        return { ok: true, value: await queued.update(baseUpdate) }
      }
      if (decision.status !== 'ready') {
        return { ok: true, value: decision }
      }
      // Use the pre-resolved owner when the card's source matches; only fall back if the session opened cold.
      const needsLegacyOwner =
        !itemOwner &&
        existing !== null &&
        !existing.body.itemOwner &&
        isBotItemMailSource(existing.body.from) &&
        !botItemMailOwner(existing.body.from)
      const recoveredOwner = needsLegacyOwner
        ? preResolvedFromJson !== null && preResolvedFromJson === JSON.stringify(existing.body.from)
          ? preResolvedOwner
          : resolveLegacyItemOwner
            ? await resolveLegacyItemOwner(existing.body.from).catch(() => null)
            : null
        : null
      const update = recoveredOwner ? { ...baseUpdate, itemOwner: recoveredOwner } : baseUpdate
      if (recoveredOwner) {
        decision = { ...decision, body: { ...decision.body, itemOwner: recoveredOwner } }
      }
      // Personal edits may use the user’s byte reserve, even for agent-origin cards.
      const refusal = await queuedMessagesPublishedBytesRefusal(
        ctx.journal,
        decision.body,
        true,
        fields.messageId
      )
      if (refusal) {
        return { ok: false, refusal }
      }
      try {
        return { ok: true, value: await queued.update(update) }
      } catch (error) {
        if (isAgentSessionAttachmentExpiredError(error)) {
          return agentSessionAttachmentExpiredRefusal(error)
        }
        throw error
      }
    },
    replay: () => null,
    rerunWhenReplayMissing: () => true
  }
  return mutateQueued(context, caller, envelope, plan)
}

/** Ephemeral edit lease, without ledger/startup; release never opens a closed conversation. */
export function holdQueuedStructuredAgentMessageEdit(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionQueuedMessageEditHoldParams
): Promise<AgentSessionQueuedMessageEditHoldResult> {
  const { sessionId, messageId } = params
  const key = { callerKey: caller.callerKey, editId: params.editId }
  return context.serialize(sessionId, async () => {
    if (params.action === 'release') {
      const journal = context.sessions.get(sessionId)?.journal
      await journal?.queuedMessages.editLeases.release(key, messageId)
      if (journal) {
        republish(context, sessionId, journal)
      }
      return { status: 'released' }
    }
    const session = await context.openConversation(sessionId)
    if (!session) {
      return { status: 'gone' }
    }
    const queued = session.journal.queuedMessages
    if (params.action !== 'acquire') {
      // Renewal adds no hold; avoid publication that would keep an unattended editor’s agent alive.
      return queued.editLeases.renew(key, messageId)
    }
    const row = await Promise.resolve(queued.get(messageId))
    const result: AgentSessionQueuedMessageEditHoldResult =
      row && queuedMessageEditableText(row.body) === null
        ? { status: 'not-editable' }
        : await Promise.resolve(
            queued.editLeases.acquire(key, {
              messageId,
              fingerprint: params.expectedBodyFingerprint
            })
          )
    republish(context, sessionId, session.journal)
    return result
  })
}

/** Publication failure cannot revoke a committed edit hold. */
export function republish(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  journal: Parameters<StructuredAgentSessionMutationContext['publish']>[1]
): void {
  try {
    context.publish(sessionId, journal)
  } catch (error) {
    context.deps.logger.warn('publishing a queued edit hold failed', {
      scope: 'queued-edit-hold',
      sessionId,
      error
    })
  }
  context.wakeQueuedDrain?.(sessionId)
}
