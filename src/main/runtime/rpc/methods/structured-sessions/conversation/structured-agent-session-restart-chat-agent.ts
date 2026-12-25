// `/restart`: stop this chat's idle agent so its next message starts the newly installed program and
// reads the settings files again. A chat with open work keeps its agent, as an account switch does.

import { RestartChatAgentParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type RestartChatAgentOutcome = 'stopped' | 'busy' | 'not-running'

/**
 * The forced idle release an account switch uses. `busy` means it stopped nothing: the agent owes
 * work (a turn, a queued send, a prompt, a background task), so its next message replaces it instead.
 * An agent that is not running is left alone, so no start that raced this read can be stopped.
 */
export async function restartChatAgent(
  host: Pick<StructuredAgentSessionHost, 'agentRunning' | 'releaseIdleSession'>,
  sessionId: string
): Promise<RestartChatAgentOutcome> {
  if (!host.agentRunning(sessionId)) {
    return 'not-running'
  }
  await host.releaseIdleSession(sessionId, true)
  return host.agentRunning(sessionId) ? 'busy' : 'stopped'
}

export const STRUCTURED_AGENT_SESSION_RESTART_CHAT_AGENT_METHODS = [
  defineMethod({
    name: 'agentSession.restartChatAgent',
    permission: 'workspace',
    share: 'not-shared',
    params: RestartChatAgentParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return { outcome: await restartChatAgent(host, params.sessionId) }
    }
  })
]
