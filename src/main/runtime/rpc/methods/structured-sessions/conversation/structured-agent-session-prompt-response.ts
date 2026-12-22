import { SHARE_BY_ENVELOPE_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { isPersonCaller } from '../../orchestration/access/worker-approval-access'
import { clientReadsOptionsWithoutModel } from '../structured-agent-session-policy'
import {
  requireStructuredAgentAudience,
  requireStructuredSessionHost as requireSessionHost,
  structuredCallerFor as callerFor
} from '../creation/structured-agent-session-gate'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  RespondParams,
  SetOptionParams,
  SetTargetSelectionParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import { RespondToQuestionParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'

function requirePromptResponsePersonCaller(ctx: RpcContext): void {
  if (ctx.plugin || !isPersonCaller(ctx)) {
    throw new InvalidArgumentError(
      'Only a person using Orca desktop or mobile can answer agent session prompts.'
    )
  }
}

export const STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS = [
  defineMethod({
    name: 'agentSession.respondToApproval',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: RespondParams,
    handler: async (params, ctx) => {
      requirePromptResponsePersonCaller(ctx)
      return requireSessionHost(ctx, params.envelope.sessionId).respondToPrompt(callerFor(ctx), {
        ...params,
        kind: 'approval'
      })
    }
  }),
  defineMethod({
    name: 'agentSession.respondToQuestion',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: RespondToQuestionParams,
    handler: async (params, ctx) => {
      requirePromptResponsePersonCaller(ctx)
      return requireSessionHost(ctx, params.envelope.sessionId).respondToPrompt(callerFor(ctx), {
        ...params,
        kind: 'question'
      })
    }
  }),
  defineMethod({
    name: 'agentSession.setOption',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: SetOptionParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).setOption(
        { ...callerFor(ctx), readsOptionsWithoutModel: clientReadsOptionsWithoutModel(ctx) },
        params
      )
  }),
  defineMethod({
    name: 'agentSession.setTargetSelection',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: SetTargetSelectionParams,
    handler: async (params, ctx) => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      if (params.targetSelection !== null && isAgentSessionProviderSwitchReleased()) {
        requireStructuredAgentAudience(ctx, params.targetSelection.agent)
      }
      return host.mutations.setTargetSelection(callerFor(ctx), params)
    }
  })
]
