import {
  ChatCallTokenParams,
  EndChatCallTokenParams,
  ToolCallerParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  BOT_TOOLS_TOKEN_ENV,
  ORCA_AGENT_SESSION_ID_ENV
} from '../../../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  endChatCallToken,
  issueChatCallToken,
  sharedToolProcessCaller
} from '../../../../agent-session/environment/shared-tool-process-callers'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { botToolRelay } from '../../../../../bots/tool-relay/bot-tool-relay'
import { botHomeFolder } from '../../../../../bots/bot-home'
import type { Bot } from '../../../../../../shared/bot-types'
import { resolveStructuredWorkerIdentityForSession } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { readActingSessionRecord } from '../../../orchestration/callers/orchestration-session-caller'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { BotController } from '../../../../../bots/bot-controller'
import { defineMethod, type RpcContext } from '../../../core'

/** Only a person at this host's own window places a chat's call: no CLI, phone or paired desktop
 *  mints a chat's identity, so no terminal can take one it was not given. */
function assertDesktop(ctx: Pick<RpcContext, 'caller'>): void {
  if (ctx.caller?.kind !== 'desktop') {
    throw new Error('forbidden')
  }
}

export type ChatCallRelay = {
  tokenOf: (botId: string) => string | null
  grantOwn: (bot: Pick<Bot, 'id' | 'folder'>) => Promise<string>
}

const chatCallRelay: ChatCallRelay = {
  tokenOf: (botId) => botToolRelay.kept.tokenOf(botId),
  // Only a bot with no token at all gets here, so no running chat's reach changes.
  grantOwn: async (bot) => (await botToolRelay.grant(bot.id, { bot: botHomeFolder(bot) })).token
}

/**
 * The identity a chat's call carries: the chat's own session, its worker handle, and for a bot's
 * chat the bot's token, so the call keeps the bot's limits. A bot none of whose chats ran since
 * Orca started has no token yet: it gets one reaching only its own tools, which its next chat
 * launch takes over. Null if a bot still has none: without it the call would pass as the owner.
 */
export async function chatCallCaller(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'> & {
    bots: Pick<BotController, 'enabled' | 'list'>
  },
  claimedSessionId: string,
  relay: ChatCallRelay = chatCallRelay
): Promise<{ sessionId: string; caller: Record<string, string> | null }> {
  const { sessionId } = await readActingSessionRecord(
    runtime,
    claimedSessionId,
    'agentSession.chatCallToken'
  )
  const bot = runtime.bots.enabled() ? botOfSession(runtime.bots, sessionId) : null
  const botToken = bot ? (relay.tokenOf(bot.id) ?? (await relay.grantOwn(bot))) : null
  if (bot && !botToken) {
    return { sessionId, caller: null }
  }
  const handle = resolveStructuredWorkerIdentityForSession(sessionId, null)?.handle
  return {
    sessionId,
    caller: {
      [ORCA_AGENT_SESSION_ID_ENV]: sessionId,
      ...(handle ? { ORCA_TERMINAL_HANDLE: handle } : {}),
      ...(botToken ? { [BOT_TOOLS_TOKEN_ENV]: botToken } : {})
    }
  }
}

export const STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS = [
  defineMethod({
    // A tool in a process several chats share trades its session's token for that chat's identity.
    name: 'agentSession.toolCaller',
    permission: 'workspace',
    share: 'not-shared',
    params: ToolCallerParams,
    handler: async (params, ctx): Promise<{ env: Readonly<Record<string, string>> | null }> => {
      // Only this host's own CLI runs in the tool process that holds the token.
      if (ctx.caller?.kind !== 'local-cli') {
        throw new Error('forbidden')
      }
      return { env: sharedToolProcessCaller(params.token) }
    }
  }),
  defineMethod({
    // A chat's voice call runs in a copy of the chat in a terminal, which trades this for the chat.
    name: 'agentSession.chatCallToken',
    permission: 'workspace',
    share: 'not-shared',
    params: ChatCallTokenParams,
    handler: async (params, ctx): Promise<{ token: string | null }> => {
      assertDesktop(ctx)
      const { sessionId, caller } = await chatCallCaller(ctx.runtime, params.sessionId)
      return { token: caller ? issueChatCallToken(sessionId, caller) : null }
    }
  }),
  defineMethod({
    name: 'agentSession.endChatCallToken',
    permission: 'workspace',
    share: 'not-shared',
    params: EndChatCallTokenParams,
    handler: async (params, ctx): Promise<{ ended: true }> => {
      assertDesktop(ctx)
      endChatCallToken(params.sessionId, params.token)
      return { ended: true }
    }
  })
]
