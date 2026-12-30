// What a bot adds to the host's idle sweep: its own idle window, and the work that keeps a chat's
// agent running however long the chat sits.
import type { Bot } from '../../shared/bot-types'
import { botChatIdleStopMs } from '../../shared/bots/bot-chat-lifecycle'
import { botOfHomeWorkspace } from '../../shared/bots/workspaces/bot-homes'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeBotsPart } from '../runtime/agent-session/runtime-bots-part'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

export type BotIdleShutdown = {
  /** The bot's own window for a chat in its home: milliseconds, null never, undefined follows the host. */
  idleMsFor: (sessionId: string) => number | null | undefined
  /** The chat's bot holds an open item in it, so its agent keeps running to take the mail. */
  holdsOpenWork: (sessionId: string) => Promise<boolean>
}

const workspaceOfSession = (sessionId: string): string | undefined =>
  getStructuredAgentSessionHost()?.deps?.store.getConversation(sessionId)?.location.workspaceId

export function createBotIdleShutdown(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records' | 'botItems'> } },
  workspaceOf: (sessionId: string) => string | undefined = workspaceOfSession
): BotIdleShutdown {
  const botOf = (sessionId: string): Bot | null =>
    botOfHomeWorkspace(runtime.parts.bots.records.list(), workspaceOf(sessionId))
  return {
    idleMsFor: (sessionId) => {
      const bot = botOf(sessionId)
      return bot ? botChatIdleStopMs(bot) : undefined
    },
    holdsOpenWork: async (sessionId) => {
      const bot = botOf(sessionId)
      const items = bot ? await runtime.parts.bots.botItems?.existingStore?.() : null
      if (!bot || !items) {
        return false
      }
      const root = createChatOrcaSessionIdResolver()(sessionId)
      const open = await items.openInChats(bot.id, [...new Set([sessionId, root])], 1)
      return open.total > 0
    }
  }
}
