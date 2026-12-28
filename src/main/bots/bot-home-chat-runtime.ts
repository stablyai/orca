import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { botHomeOfChat } from './access/bot-conversation-acts-for'
import { requireStructuredHost } from './hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotChatDependencies, startBotSession } from './chats/bot-chat-session'
import { botHomeActsFor } from '#shared/bots/chats/bot-home-of'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { showBotSessionTab, syncBotSessionTabSnapshot } from './chats/bot-session-tab-show'
import { structuredSessionCloseSettled } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { closeReplacedBotChat, isBotSessionThreadLinked } from './chats/bot-chat-replacement'

export type AutomaticHomeRotation = {
  admit: () => boolean
  rotationCursor: () => AgentJournalCursor | null
  onIdleHandover?: (next: string) => void
}

export function botHomeChatDependencies(
  runtime: OrcaRuntimeService,
  startSession: typeof startBotSession,
  automatic?: AutomaticHomeRotation
): Omit<BotChatDependencies, 'handOverRuns' | 'dropUnreadMail'> {
  let awaitedHost: Awaited<ReturnType<typeof requireStructuredHost>> | null = null
  return {
    bots: automatic
      ? {
          list: () => runtime.bots.list(),
          setHome: (id, of, sessionId, agent) => {
            const bot = runtime.bots.list().find((entry) => entry.id === id)
            if (!bot || !automatic.admit()) {
              throw new Error('home_rotation_changed')
            }
            return runtime.bots.setHome(id, of, sessionId, agent, bot)
          }
        }
      : runtime.bots,
    moveRunChat: (run, from, to) => runtime.moveAutomationRunChat(run, from, to),
    host: async () => (awaitedHost = await requireStructuredHost(runtime)),
    createChat: async (bot, sessionId, of) => {
      if (automatic && !automatic.admit()) {
        throw new Error('home_rotation_changed')
      }
      await startSession(runtime, bot, {
        sessionId,
        actsFor: { actsFor: botHomeActsFor(bot, of) },
        ...(automatic ? { background: true, refuseDuringShutdown: true } : {})
      })
    },
    showTab: (bot, sessionId) => showBotSessionTab(runtime.parts.chats, bot, sessionId),
    isTabActive: (bot, sessionId) =>
      !automatic &&
      runtime.parts.chats.isActiveStructuredAgentSessionTab(
        folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId
      ),
    activateTab: async (bot, sessionId) => {
      await showBotSessionTab(runtime.parts.chats, bot, sessionId, { activate: true })
      runtime.parts.chats.focusLaunchedChatInHostWindow(
        folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId,
        { inPlace: true }
      )
    },
    holdTabPlace: (sessionId) => runtime.parts.chats.holdChatTabPlace(sessionId),
    syncVisibleTab: (host, bot, sessionId) =>
      syncBotSessionTabSnapshot(runtime.parts, host, bot, sessionId),
    holdQuestions: (sessionId) => runtime.holdQuestionSession?.(sessionId) ?? (() => {}),
    closeChat: async (live) => {
      if (!automatic || !awaitedHost) {
        return closeReplacedBotChat(runtime, live)
      }
      let reason = 'unknown'
      try {
        await awaitedHost.close(live, 'evict', {
          evictedBy: 'bot-chat-replaced',
          admit: (work) => {
            const current = automatic.admit()
            const reading = (awaitedHost?.reads.subscriberCount(live) ?? 1) > 0
            reason = `${work.state}; same=${work.sessionId === live}; current=${current}; reading=${reading}`
            const expected = automatic.rotationCursor()
            const unchanged =
              !expected || (!!work.cursor && sameJournalCursor(expected, work.cursor))
            return (
              work.sessionId === live && work.state === 'idle' && current && !reading && unchanged
            )
          }
        })
      } catch {
        throw new Error(`home_rotation_deferred: ${reason}`)
      }
      return { stopped: structuredSessionCloseSettled(live) }
    },
    isThreadLinked: (sessionId) => isBotSessionThreadLinked(runtime, sessionId),
    homeOfChat: (bot, sessionId) => botHomeOfChat(runtime, bot, sessionId)
  }
}
