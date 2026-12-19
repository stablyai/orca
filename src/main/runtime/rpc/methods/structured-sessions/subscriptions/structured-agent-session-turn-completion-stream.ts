// Emit future turn completions and opted-in prompts only; unlike status snapshots, missed edges never replay.

import { SHARE_SCOPED } from '../../../../../../shared/bots/bot-share-rpc-methods'
import { defineMethod, defineStreamingMethod } from '../../../core'
import {
  requireStructuredCapability,
  requireStructuredHost as requireHost
} from '../creation/structured-agent-session-gate'
import {
  AcknowledgeAttentionParams,
  SubscribeTurnCompletionsParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import { structuredAgentSessionTurnCompletionSubscriptionId } from './structured-agent-session-subscription-id'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'
import { clientReadsStructuredSessionAgent } from '../structured-agent-session-policy'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { openTeammateChatFilter } from '../../../../../bots/team-share/teammate-workspace-view'
import {
  isOwnerWorkSession,
  isWorkOf,
  workPersonOfSession
} from '../../../../../bots/team-share/work-person'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export const STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS = [
  // Retire delivered attention covered by the journal boundary without installing the host.
  defineMethod({
    name: 'agentSession.acknowledgeAttention',
    permission: 'workspace',
    share: 'not-shared',
    params: AcknowledgeAttentionParams,
    handler: async (params, ctx) => {
      requireStructuredCapability(ctx)
      const host = getStructuredAgentSessionHost()
      const scope = host
        ? host.attentionReads.sessionLocation(params.sessionId)
        : (await ctx.runtime.openAgentSessionRecordStore()).getConversation(params.sessionId)
            ?.location
      ctx.runtime.acknowledgeNotificationAttention(
        {
          reads: [
            {
              sessionId: params.sessionId,
              observedCursor: params.observedCursor,
              ...(scope ? { scope } : {})
            }
          ]
        },
        ctx.callerScope
      )
      return { acknowledged: true }
    }
  }),
  defineStreamingMethod({
    name: 'agentSession.subscribeTurnCompletions',
    permission: 'workspace',
    share: SHARE_SCOPED,
    params: SubscribeTurnCompletionsParams,
    handler: async (params, ctx, emit) => {
      const host = requireHost(ctx)
      const subscriptionId = structuredAgentSessionTurnCompletionSubscriptionId(ctx)
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      const scope = botShareScopeOf(ctx)
      // A view of another person's workspace stays open and quiet.
      if (scope && (scope.viewedBy !== undefined || scope.viewsOwnerList)) {
        return
      }
      const teammate = await openTeammateChatFilter(ctx)
      if (stream.isClosed()) {
        teammate?.dispose()
        return
      }
      const scoped = botShareScopedView(ctx)?.['agentSession.subscribeTurnCompletions']
      const ownsSession = (sessionId: string): boolean => {
        if (!scope) {
          return isOwnerWorkSession(ctx.runtime, sessionId)
        }
        if (teammate) {
          return (
            teammate.listed(sessionId) &&
            isWorkOf(workPersonOfSession(ctx.runtime, sessionId), { accountId: scope.accountId })
          )
        }
        return scoped ? scoped(sessionId) : false
      }
      const stopCompletions = host.subscribeTurnCompletions({
        id: subscriptionId,
        // A client that cannot read an agent's rows is not told that agent's edges either.
        emit: (event) => {
          const sessionId =
            event.type === 'completion'
              ? event.completion.sessionId
              : event.type === 'prompt'
                ? event.prompt.sessionId
                : undefined
          if (
            sessionId === undefined ||
            (clientReadsStructuredSessionAgent(ctx, host.sessionAgent(sessionId) ?? '') &&
              ownsSession(sessionId))
          ) {
            emit(event)
          }
        },
        includePrompts: params.includePrompts === true
      })
      dispose = () => {
        stopCompletions()
        teammate?.dispose()
      }
      if (stream.isClosed()) {
        dispose()
      }
    }
  })
]
