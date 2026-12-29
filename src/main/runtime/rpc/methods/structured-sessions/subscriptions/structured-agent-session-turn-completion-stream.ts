// Emit future turn completions and opted-in prompts only; unlike status snapshots, missed edges never replay.

import { SHARE_SCOPED } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { defineMethod, defineStreamingMethod } from '../../../core'
import {
  requireStructuredCapability,
  requireStructuredHost as requireHost
} from '../creation/structured-agent-session-gate'
import {
  AcknowledgeAttentionParams,
  SubscribeTurnCompletionsParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { structuredAgentSessionTurnCompletionSubscriptionId } from './structured-agent-session-subscription-id'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'
import { clientReadsStructuredSessionAgent } from '../structured-agent-session-policy'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { openTeammateChatFilter } from '../../../../../bots/team-share/teammate-workspace-view'
import { isOwnerWorkSession } from '../../../../../bots/team-share/work-person'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED, MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

export const STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS = [
  // Retire delivered attention covered by the journal boundary without installing the host.
  defineMethod({
    name: 'agentSession.acknowledgeAttention',
    permission: 'workspace',
    share: 'not-shared',
    // A phone's chat on screen reads like a desktop's; gated on agent-session.attention-ack.phone.v1.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: AcknowledgeAttentionParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.acknowledgeAttention']> => {
      requireStructuredCapability(ctx)
      if (!params.homeResultOnly) {
        const host = getStructuredAgentSessionHost()
        const scope = host
          ? host.reads.attentionReads.sessionLocation(params.sessionId)
          : (await ctx.runtime.parts.host.openAgentSessionRecordStore()).getConversation(
              params.sessionId
            )?.location
        ctx.runtime.parts.events.acknowledgeOwnerAttention(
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
      }
      // Phone views already require a visible tail. A desktop pane can acknowledge
      // prompts and turns while its reader is still parked in history.
      if (
        (params.homeResultOnly || ctx.clientKind === 'mobile') &&
        ctx.callerScope?.kind !== 'bot-share'
      ) {
        const botId = ctx.runtime.parts.bots.records.homeResults.read(
          params.sessionId,
          params.observedCursor
        )
        if (botId) {
          ctx.runtime.parts.bots.notifyBotsChanged({ kinds: ['bot'], botIds: [botId] })
        }
      }
      return { acknowledged: true }
    }
  }),
  defineStreamingMethod({
    name: 'agentSession.subscribeTurnCompletions',
    permission: 'workspace',
    share: SHARE_SCOPED,
    callers: {
      phone: 'refused',
      teammate: MEMBER_FILTERED,
      viewWindow: 'quiet-stream'
    },
    params: SubscribeTurnCompletionsParams,
    handler: async (params, ctx, emit) => {
      const host = requireHost(ctx)
      const subscriptionId = structuredAgentSessionTurnCompletionSubscriptionId(ctx)
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      const teammate = await openTeammateChatFilter(ctx)
      if (stream.isClosed()) {
        teammate?.dispose()
        return
      }
      const scoped = botShareScopedView(ctx)?.['agentSession.subscribeTurnCompletions']
      const ownsSession = scoped
        ? (sessionId: string) => scoped(sessionId, teammate?.listed)
        : (sessionId: string) => isOwnerWorkSession(ctx.runtime, sessionId)
      const stopCompletions = host.subscribeTurnCompletions({
        id: subscriptionId,
        userNotifications: true,
        // A client that cannot read an agent's rows is not told that agent's edges either.
        emit: (event) => {
          const deliver = (): void => {
            if (stream.isClosed()) {
              return
            }
            const sessionId =
              event.type === 'completion'
                ? event.completion.sessionId
                : event.type === 'prompt'
                  ? event.prompt.sessionId
                  : undefined
            if (
              sessionId === undefined ||
              (clientReadsStructuredSessionAgent(ctx, host.reads.sessionAgent(sessionId) ?? '') &&
                ownsSession(sessionId))
            ) {
              emit(event)
            }
          }
          if (teammate) {
            teammate.after(deliver)
          } else {
            deliver()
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
