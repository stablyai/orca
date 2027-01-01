// Re-enforces an automation's permission ceiling inside a serialized session lane right before dispatch.
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { mintAgentSessionOperationId } from '../../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { applyStructuredAgentSessionPermissionPick } from '../options/structured-agent-session-live-permission'
import { recordStructuredAgentSessionOptionIntent } from '../options/structured-agent-session-option-intent'
import {
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { setOptionPlan } from './structured-agent-session-mutation-plans'
import { openForWrite } from './structured-agent-session-send-preparation'

const PERMISSION_REFUSAL_MESSAGE =
  "Could not apply the bot's permission mode to this chat before running the automation."

function permissionRefusal(): AgentSessionWireRefusal {
  return {
    code: 'agent_session_operation_invalid',
    message: PERMISSION_REFUSAL_MESSAGE
  }
}

/** Caller already holds `context.serialize(sessionId)`. Narrows the chat in-lock if it widened
 *  above the automation's permission ceiling while queued; refuses dispatch if narrowing fails. */
export async function enforceQueuedAutomationPermissionInLock(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  body: AgentJournalMessageItem
): Promise<{ ok: true } | { ok: false; refusal: AgentSessionWireRefusal }> {
  const required = context.deps.requiredQueuedAutomationPermission?.(sessionId, body)
  if (!required) {
    return { ok: true }
  }
  if (required.mode === 'unsupported' || context.deps.store.readOnly) {
    return { ok: false, refusal: permissionRefusal() }
  }
  const record = context.deps.store.getRecord(sessionId)
  if (!record) {
    return { ok: false, refusal: permissionRefusal() }
  }
  const caller = { callerKey: `bot:${required.botId}` }
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: required.mode }
  const envelope = {
    sessionId,
    clientOperationId: mintAgentSessionOperationId(Date.now()),
    expectedRuntimeFence: record.lease.runtimeFence,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method: 'agentSession.setOption',
      sessionId,
      fields
    })
  }
  const params = { envelope, ...fields }
  const result = await runStructuredAgentSessionMutation(
    context,
    caller,
    envelope,
    {
      ...setOptionPlan(params),
      conversationWrite: true,
      run: async (ctx) => {
        const picked = await recordStructuredAgentSessionOptionIntent(context.deps, ctx, params, {
          readsWithoutModel: true
        })
        if (picked.ok) {
          applyStructuredAgentSessionPermissionPick(context, ctx)
          context.deps.onPermissionPicked?.(ctx.sessionId, caller.callerKey)
          context.wakeDelivery(ctx.sessionId)
        }
        return picked
      }
    },
    openForWrite(context, envelope)
  )
  return result.ok ? { ok: true } : { ok: false, refusal: result.refusal }
}
