import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { botHomeOfChat } from './access/bot-conversation-acts-for'
import { requireStructuredHost } from './hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botChatSessions, startBotSession } from './chats/bot-chat-session'
import { botHomeActsFor } from '#shared/bots/chats/bot-home-of'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { showBotSessionTab, syncBotSessionTabSnapshot } from './chats/bot-session-tab-show'
import { structuredSessionCloseSettled } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  closeReplacedBotChat,
  dropReplacedChatMail,
  handOverReplacedBotChatRuns,
  isBotSessionThreadLinked
} from './chats/bot-chat-replacement'

export function runtimeBotChats(
  runtime: OrcaRuntimeService,
  automatic?: {
    admit: () => boolean
    liveSessionId: () => string
    summaryCursor?: () => AgentJournalCursor | null
  }
) {
  let awaitedHost: Awaited<ReturnType<typeof requireStructuredHost>> | null = null
  return botChatSessions({
    bots: automatic
      ? {
          list: () => runtime.parts.bots.records.list(),
          setHome: (id, of, sessionId, agent) => {
            const bot = runtime.parts.bots.records.list().find((entry) => entry.id === id)
            if (!bot || !automatic.admit()) {
              throw new Error('home_rotation_changed')
            }
            return runtime.parts.bots.records.setHome(id, of, sessionId, agent, bot)
          }
        }
      : runtime.parts.bots.records,
    ...(automatic
      ? { replacementVisibility: 'preserve' as const, replacementSource: automatic.liveSessionId }
      : {}),
    moveRunChat: (run, from, to) => runtime.parts.commands.automations.moveRunChat(run, from, to),
    host: async () => (awaitedHost = await requireStructuredHost(runtime)),
    createChat: async (bot, sessionId, of) => {
      if (automatic && !automatic.admit()) {
        throw new Error('home_rotation_changed')
      }
      await startBotSession(runtime, bot, {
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
        {
          inPlace: true
        }
      )
    },
    holdTabPlace: (sessionId) => runtime.parts.chats.holdChatTabPlace(sessionId),
    syncVisibleTab: (host, bot, sessionId) =>
      syncBotSessionTabSnapshot(runtime.parts, host, bot, sessionId),
    closeChat: async (sessionId) => {
      if (!automatic || !awaitedHost) {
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
            const expected = automatic.summaryCursor?.()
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
    },
    holdQuestions: (sessionId) => runtime.parts.bots.holdQuestionSession(sessionId),
    handOverRuns: (bot, of, replaced, next) =>
      handOverReplacedBotChatRuns(runtime, bot, automatic?.liveSessionId() ?? replaced, next, of),
    dropUnreadMail: (bot, replaced) => dropReplacedChatMail(runtime, bot.id, replaced),
    isThreadLinked: (sessionId) => isBotSessionThreadLinked(runtime, sessionId),
    homeOfChat: (bot, sessionId) => botHomeOfChat(runtime, bot, sessionId)
  })
}
