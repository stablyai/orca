import { SHARE_BY_ENVELOPE_SESSION } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { typedByOf } from '../../../callers/rpc-caller-typed-by'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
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
import { RespondToQuestionParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { decodeAgentSessionQuestionAnswers } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { assertConfinedTeammateAttachmentPaths } from '../attachments/confined-teammate-attachment-admission'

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
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      const answers =
        params.answers ??
        (params.optionId ? decodeAgentSessionQuestionAnswers(params.optionId) : null) ??
        []
      const attachmentPaths = answers.flatMap((answer) => answer.attachments ?? [])
      if (attachmentPaths.length > 0) {
        await assertConfinedTeammateAttachmentPaths(ctx, attachmentPaths)
      }
      return host.mutations.respondToPrompt(callerFor(ctx), {
        ...params,
        kind: 'question'
      })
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
