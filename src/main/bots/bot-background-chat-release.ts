// A bot's background chat (a thread, a run, a handed-over request) stops its agent soon after a turn
// that finished: item mail and requests keep waking these chats, and each wake renewing the idle
// window piles their agents up. Mail starts the agent again.
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { TurnEndedVerdict } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { BotController } from './bot-controller'
import { botOfSession } from './bot-session-tabs'

/** Long enough that a reply or report right after the turn finds the agent still up. */
export const BOT_BACKGROUND_CHAT_RELEASE_DELAY_MS = 2 * 60_000

export type BotBackgroundChatRelease = {
  turnEnded: (sessionId: string, ended?: TurnEndedVerdict) => void
}

export function botBackgroundChatRelease(deps: {
  isBotBackgroundChat: (sessionId: string) => boolean
  /** Keeps a chat that owes work or is viewed, and any chat while idle stop is Never. */
  release: (sessionId: string) => Promise<void>
  delayMs?: number
}): BotBackgroundChatRelease {
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const isBackground = (sessionId: string): boolean => {
    try {
      return deps.isBotBackgroundChat(sessionId)
    } catch {
      return false
    }
  }
  return {
    turnEnded: (sessionId, ended) => {
      clearTimeout(pending.get(sessionId))
      pending.delete(sessionId)
      // A failed turn may yet be continued (a usage limit's auto-continue), so it keeps the window.
      if (ended?.outcome !== 'success' || !isBackground(sessionId)) {
        return
      }
      const timer = setTimeout(() => {
        pending.delete(sessionId)
        // Opened in a tab meanwhile: the person's chat now.
        if (!isBackground(sessionId)) {
          return
        }
        void deps
          .release(sessionId)
          .catch((error: unknown) =>
            console.warn('[bots] could not release a background chat', error)
          )
      }, deps.delayMs ?? BOT_BACKGROUND_CHAT_RELEASE_DELAY_MS)
      timer.unref?.()
      pending.set(sessionId, timer)
    }
  }
}

function chatRoot(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

/** Tabless chats in a bot's home other than its Home Chat, which keeps the idle window. */
export function runtimeBotBackgroundChatRelease(
  bots: Pick<BotController, 'list'>
): BotBackgroundChatRelease {
  return botBackgroundChatRelease({
    isBotBackgroundChat: (sessionId) => {
      const host = getStructuredAgentSessionHost()
      if (!host?.deps.store.isSessionInBackground(sessionId)) {
        return false
      }
      const bot = botOfSession(bots, sessionId, host)
      return (
        bot !== null && (!bot.chatSessionId || chatRoot(bot.chatSessionId) !== chatRoot(sessionId))
      )
    },
    release: async (sessionId) => {
      await getStructuredAgentSessionHost()?.releaseIdleSession(sessionId)
    }
  })
}
