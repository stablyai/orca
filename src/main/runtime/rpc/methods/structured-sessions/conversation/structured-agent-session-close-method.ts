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
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCloseWork } from '../../../../../native-chat/agent-session-wire/termination/structured-agent-session-close-work'
import { sameProviderChild } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import type { RpcContext } from '../../../core'
import { noteStructuredAgentSessionClose } from '../creation/structured-agent-session-close-before-create'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from '../../../../agent-session/lifecycle/structured-agent-session-close'

/** The one chat close: `agentSession.close` (the UI) and `agent.closeChat` (the CLI) both end here.
 *  `requireHost` runs after the close is recorded, so a failed close still fences racing creates. */
export async function closeStructuredChat(
  ctx: Pick<RpcContext, 'runtime' | 'callerScope'>,
  sessionId: string,
  requireHost: () => StructuredAgentSessionHost,
  /** The last word on closing, judged in the session's own lane as the host accepts turns; a refusal
   *  throws before the provider stops or the tab hides. A bot's chat never stops, so it is not asked. */
  admit?: (work: StructuredAgentSessionCloseWork) => boolean,
  /** A forced close stops only the provider it met: a replacement started since is left running. */
  bindForcedStop = false
): Promise<{ superseded: boolean }> {
  // A bot's thread or run keeps working when its tab closes; it waits in the bot's Activity.
  const keepRunning = runsForBot(ctx.runtime.bots, sessionId)
  const admitted = admit !== undefined && !keepRunning
  // Record close before requiring host so even failed closes fence racing creates.
  if (!keepRunning && !admitted) {
    noteStructuredAgentSessionClose(
      sessionId,
      (getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId) ?? null) !== null
    )
  }
  const host = requireHost()
  if (admitted) {
    await host.close(sessionId, 'user-close', admit)
    noteStructuredAgentSessionClose(
      sessionId,
      (host.deps.store.getConversation(sessionId) ?? null) !== null
    )
  }
  const closeProvider = !keepRunning && !admitted
  const metProvider = bindForcedStop ? host.closeProbe(sessionId).providerChild : undefined
  let providerReplaced = false
  const stopProvider = async (): Promise<void> => {
    if (!bindForcedStop) {
      await host.close(sessionId, 'user-close')
      return
    }
    let refused = false
    try {
      await host.close(sessionId, 'user-close', () => {
        const now = host.closeProbe(sessionId).providerChild
        refused = !(
          metProvider === now ||
          (metProvider && now && sameProviderChild(metProvider, now))
        )
        return !refused
      })
    } catch (error) {
      if (!refused) {
        throw error
      }
      providerReplaced = true
    }
  }
  // The caller's close: a teammate's in their own Home closes their tab only.
  if (
    !(
      await ctx.runtime.closeChatTabs({
        people: [callerTabPerson(ctx.callerScope)],
        sessionId
      })
    ).hostList
  ) {
    if (closeProvider) {
      await stopProvider()
    }
    return { superseded: providerReplaced }
  }
  const surface = captureStructuredSessionSurface(host, sessionId, ctx.runtime)
  let committed = false
  try {
    const result = await retireCapturedStructuredSessionSurface(
      host,
      sessionId,
      surface,
      ctx.runtime,
      keepRunning
    )
    if (result.error !== undefined) {
      throw result.error
    }
    committed = result.committed
  } finally {
    if (closeProvider) {
      await stopProvider()
    }
  }
  // Another operation replaced the captured tab or provider; each was left alone.
  return { superseded: !committed || providerReplaced }
}

export const STRUCTURED_AGENT_SESSION_CLOSE_METHOD = defineLayoutWriteMethod({
  // Close only provider/in-memory state, preserving record/journal for future attachment.
  name: 'agentSession.close',
  permission: 'workspace',
  share: 'not-shared',
  params: OptionsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    await closeStructuredChat(ctx, params.sessionId, () => requireStructuredCleanupHost(ctx))
    return { ok: true as const }
  }
})
