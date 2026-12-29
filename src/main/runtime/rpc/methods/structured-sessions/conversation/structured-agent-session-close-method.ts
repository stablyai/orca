import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  requireStructuredCapability,
  requireStructuredCleanupHost
} from '../creation/structured-agent-session-gate'
import { runsForBot } from '../../../../../bots/chats/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { noteStructuredAgentSessionClose } from '../creation/structured-agent-session-close-before-create'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from '../../../../agent-session/lifecycle/structured-agent-session-close'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_CLOSE_METHOD = defineLayoutWriteMethod({
  // Close only provider/in-memory state, preserving record/journal for future attachment.
  name: 'agentSession.close',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: OptionsParams,
  handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.close']> => {
    requireStructuredCapability(ctx)
    // A bot's thread or run keeps working when its tab closes; it waits in the bot's Activity.
    const keepRunning = runsForBot(ctx.runtime.parts.bots.records, params.sessionId)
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
        await ctx.runtime.parts.tabClose.closeChatTabs({
          people: [callerTabPerson(ctx.callerScope)],
          sessionId: params.sessionId
        })
      ).hostList
    ) {
      if (!keepRunning) {
        await host.close(params.sessionId, 'user-close')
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
    }
    return { ok: true as const }
  }
})
