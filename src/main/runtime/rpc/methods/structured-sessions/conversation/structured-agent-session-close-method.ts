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
import { runsForBot } from '../../../../../bots/bot-session-tabs'
import { closeUserBotChat } from '../../../../../bots/bot-user-chat-close'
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
    const forBot = runsForBot(ctx.runtime.bots, params.sessionId)
    // Record close before requiring host so even failed closes fence racing creates.
    if (!forBot) {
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
      if (!forBot) {
        await host.close(params.sessionId, 'user-close')
      }
      return { ok: true as const }
    }
    const surface = captureStructuredSessionSurface(host, params.sessionId, ctx.runtime)
    if (forBot) {
      const result = await closeUserBotChat(
        host,
        params.sessionId,
        'user-close',
        surface,
        ctx.runtime
      )
      if (result.error !== undefined) {
        throw result.error
      }
      return { ok: true as const }
    }
    try {
      const result = await retireCapturedStructuredSessionSurface(
        host,
        params.sessionId,
        surface,
        ctx.runtime
      )
      if (result.error !== undefined) {
        throw result.error
      }
    } finally {
      await host.close(params.sessionId, 'user-close')
    }
    return { ok: true as const }
  }
})
