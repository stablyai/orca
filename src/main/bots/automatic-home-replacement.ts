import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { requireStructuredHost } from './hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { startBotSession, type BotChatDependencies } from './chats/bot-chat-session'
import { closeReplacedBotChat } from './chats/bot-chat-replacement'
import { botHomeActsFor } from '#shared/bots/chats/bot-home-of'
import { structuredSessionCloseSettled } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'

/** What a Home replaced by rotation does differently from one a person resets. */
export function automaticHomeReplacement(
  runtime: OrcaRuntimeService,
  automatic: {
    admit: () => boolean
    liveSessionId: () => string
    summaryCursor: () => AgentJournalCursor | null
  }
): Partial<BotChatDependencies> {
  let awaitedHost: Awaited<ReturnType<typeof requireStructuredHost>> | null = null
  return {
    bots: {
      list: () => runtime.parts.bots.records.list(),
      setHome: (id, of, sessionId, agent) => {
        const bot = runtime.parts.bots.records.list().find((entry) => entry.id === id)
        if (!bot || !automatic.admit()) {
          throw new Error('home_rotation_changed')
        }
        return runtime.parts.bots.records.setHome(id, of, sessionId, agent, bot)
      }
    },
    replacementVisibility: 'preserve',
    replacementSource: automatic.liveSessionId,
    host: async () => (awaitedHost = await requireStructuredHost(runtime)),
    createChat: async (bot, sessionId, of) => {
      if (!automatic.admit()) {
        throw new Error('home_rotation_changed')
      }
      await startBotSession(runtime, bot, {
        sessionId,
        actsFor: { actsFor: botHomeActsFor(bot, of) },
        background: true,
        refuseDuringShutdown: true
      })
    },
    isTabActive: () => false,
    closeChat: async (sessionId) => {
      if (!awaitedHost) {
        return closeReplacedBotChat(runtime, sessionId)
      }
      const live = automatic.liveSessionId()
      let reason = 'unknown'
      try {
        await awaitedHost.close(live, 'evict', {
          evictedBy: 'bot-chat-replaced',
          admit: (work) => {
            const current = automatic.admit()
            const reading = (awaitedHost?.reads.subscriberCount(live) ?? 1) > 0
            reason = `${work.state}; same=${work.sessionId === live}; current=${current}; reading=${reading}`
            const expected = automatic.summaryCursor()
            const summarized =
              !expected || (!!work.cursor && sameJournalCursor(expected, work.cursor))
            return (
              work.sessionId === live && work.state === 'idle' && current && !reading && summarized
            )
          }
        })
      } catch {
        throw new Error(`home_rotation_deferred: ${reason}`)
      }
      return { stopped: structuredSessionCloseSettled(live) }
    }
  }
}
