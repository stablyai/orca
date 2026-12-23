import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import {
  requireStructuredCapability,
  requireStructuredCleanupHost
} from '../creation/structured-agent-session-gate'
import { botOfSession, runsForBot } from '../../../../../bots/bot-session-tabs'
import { reviewClosedBotChat } from '../../../../../bots/bot-close-review'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { noteStructuredAgentSessionClose } from '../creation/structured-agent-session-close-before-create'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from '../../../../agent-session/lifecycle/structured-agent-session-close'

export const STRUCTURED_AGENT_SESSION_CLOSE_METHOD = defineLayoutWriteMethod({
  // Close only provider/in-memory state, preserving record/journal for future attachment.
  name: 'agentSession.close',
  permission: 'workspace',
  share: 'not-shared',
  params: OptionsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    // A bot's thread or run keeps working when its tab closes; it waits in the bot's Activity.
    const keepRunning = runsForBot(ctx.runtime.bots, params.sessionId)
    const ownerCloseBot =
      !ctx.caller ||
      isAgentRpcCaller(ctx.caller) ||
      ctx.plugin ||
      ctx.callerScope?.kind === 'bot-share'
        ? null
        : botOfSession(ctx.runtime.bots, params.sessionId)
    // Record close before requiring host so even failed closes fence racing creates.
    if (!keepRunning) {
      noteStructuredAgentSessionClose(
        params.sessionId,
        (getStructuredAgentSessionHost()?.deps.store.getConversation(params.sessionId) ?? null) !==
          null
      )
    }
    const host = requireStructuredCleanupHost(ctx)
    // The caller's close: a teammate's in their own Home closes their tab only.
    if (
      !(
        await ctx.runtime.closeChatTabs({
          people: [callerTabPerson(ctx.callerScope)],
          sessionId: params.sessionId
        })
      ).hostList
    ) {
      if (!keepRunning) {
        await host.close(params.sessionId, 'user-close')
      }
      if (ownerCloseBot) {
        void Promise.resolve()
          .then(() => reviewClosedBotChat(ctx.runtime, params.sessionId))
          .catch(() =>
            console.warn('[bots] close review could not start', {
              sourceSessionId: params.sessionId
            })
          )
      }
      return { ok: true as const }
    }
    const surface = captureStructuredSessionSurface(host, params.sessionId, ctx.runtime)
    try {
      const result = await retireCapturedStructuredSessionSurface(
        host,
        params.sessionId,
        surface,
        ctx.runtime,
        keepRunning
      )
      if (result.error !== undefined) {
        throw result.error
      }
    } finally {
      if (!keepRunning) {
        await host.close(params.sessionId, 'user-close')
      }
      if (ownerCloseBot) {
        void Promise.resolve()
          .then(() => reviewClosedBotChat(ctx.runtime, params.sessionId))
          .catch(() =>
            console.warn('[bots] close review could not start', {
              sourceSessionId: params.sessionId
            })
          )
      }
    }
    return { ok: true as const }
  }
})
