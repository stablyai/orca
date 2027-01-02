import { SHARE_BY_ENVELOPE_SESSION } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { typedByOf } from '../../../callers/rpc-caller-typed-by'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import {
  canConsentToStructuredAgentDefaultModel,
  clientReadsOptionsWithoutModel
} from '../structured-agent-session-policy'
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
import { RespondToQuestionParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

function requirePersonInteractionCaller(ctx: RpcContext, action: string): void {
  if (!isPersonRpcCaller(ctx) || ctx.orchestrationCaller !== undefined) {
    throw new InvalidArgumentError(`Only a person using Orca desktop or mobile can ${action}.`)
  }
}

export const STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS = [
  defineMethod({
    name: 'agentSession.respondToApproval',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: RespondParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.respondToApproval']> => {
      requirePersonInteractionCaller(ctx, 'answer agent session prompts')
      return requireSessionHost(ctx, params.envelope.sessionId).mutations.respondToPrompt(
        callerFor(ctx),
        {
          ...params,
          kind: 'approval'
        }
      )
    }
  }),
  defineMethod({
    name: 'agentSession.respondToQuestion',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: RespondToQuestionParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.respondToQuestion']> => {
      requirePersonInteractionCaller(ctx, 'answer agent session prompts')
      return requireSessionHost(ctx, params.envelope.sessionId).mutations.respondToPrompt(
        callerFor(ctx),
        {
          ...params,
          kind: 'question'
        }
      )
    }
  }),
  defineMethod({
    name: 'agentSession.setOption',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: SetOptionParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.setOption']> => {
      if (params.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
        requirePersonInteractionCaller(ctx, 'change agent session permission mode')
      }
      if (params.key === AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID) {
        requirePersonInteractionCaller(ctx, "change an agent's default model")
        if (!canConsentToStructuredAgentDefaultModel(ctx)) {
          throw new InvalidArgumentError(
            'Only the owner can consent to changing the agent’s default model.'
          )
        }
      }
      return requireSessionHost(ctx, params.envelope.sessionId).mutations.setOption(
        { ...callerFor(ctx), readsOptionsWithoutModel: clientReadsOptionsWithoutModel(ctx) },
        params
      )
    }
  }),
  defineMethod({
    name: 'agentSession.setTargetSelection',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: SetTargetSelectionParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.setTargetSelection']> => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      if (params.targetSelection !== null && isAgentSessionProviderSwitchReleased()) {
        requireStructuredAgentAudience(ctx, params.targetSelection.agent)
      }
      return host.mutations.setTargetSelection(callerFor(ctx), {
        ...params,
        typedBy: typedByOf(ctx)
      })
    }
  })
]
