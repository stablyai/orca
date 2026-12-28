import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionOptionResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { openForWrite } from './structured-agent-session-send-preparation'
import { setOptionPlan } from './structured-agent-session-mutation-plans'
import '../options/structured-agent-session-options-read'
import { recordStructuredAgentSessionOptionIntent } from '../options/structured-agent-session-option-intent'
import { confirmIdleStructuredAgentSessionOption } from '../options/structured-agent-session-idle-option'
import { switchStructuredAgentSessionModelProvider } from '../options/structured-agent-session-model-provider'
import { applyStructuredAgentSessionPermissionPick } from '../options/structured-agent-session-live-permission'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'

export async function setStructuredAgentSessionOption(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; key: string; value: string }
): Promise<AgentSessionMutationResult<AgentSessionOptionResult>> {
  const plan = setOptionPlan(params)
  const noChoice =
    caller.readsOptionsWithoutModel === false && params.key === 'model' && params.value === ''
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    {
      ...plan,
      conversationWrite: true,
      run: async (ctx) => {
        if (params.key === 'modelProvider') {
          return switchStructuredAgentSessionModelProvider(context, ctx, params)
        }
        const picked = await recordStructuredAgentSessionOptionIntent(context.deps, ctx, params, {
          readsWithoutModel: caller.readsOptionsWithoutModel !== false
        })
        if (picked.ok && params.key === 'model' && params.value) {
          context.deps.adapter.noteModelPick?.({ sessionId: ctx.sessionId, fence: ctx.fence })
        }
        if (picked.ok && params.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
          applyStructuredAgentSessionPermissionPick(context, ctx)
          context.deps.onPermissionPicked?.(ctx.sessionId, caller.callerKey)
          context.wakeDelivery(ctx.sessionId)
        } else if (picked.ok) {
          const confirming = confirmIdleStructuredAgentSessionOption(context, ctx, params)
          context.trackProviderOperation?.(confirming)
          void confirming.catch((error) => {
            ctx.logger.warn('confirming idle session metadata failed', {
              scope: 'idle-option',
              sessionId: ctx.sessionId,
              error
            })
          })
        }
        return picked
      },
      ...(noChoice
        ? {
            settledOutcome: (value: AgentSessionOptionResult) => ({
              status: 'succeeded' as const,
              sessionId: params.envelope.sessionId,
              optionResult: { version: 1, ...value }
            })
          }
        : {})
    },
    openForWrite(context, params.envelope)
  )
}
