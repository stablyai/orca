import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botGroupRoomOfSession } from './bot-group-runtime'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { captureFolderWorkspaceReads } from '../persistence/restoring-sessions/folder-workspace-write-options'
import type { WorkspaceViewers } from '../runtime/sidebar-inputs/temporal/workspace-viewers'
import type { BotGroupRoomOfSession } from '../runtime/agent-session/lifecycle/structured-agent-session-mobile-attention'
import type { BotRecentChatsSection } from './bot-recent-chats'
import type { BotTurnNoteRead } from './bot-active-work'
import { isRegisteredLookOpening } from './bot-look-around-runtime'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnNotes } from './bot-turn-notes'
import type { Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import type { BotItemMail } from './bot-items-schema'
import type { TurnEndedVerdict } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeFinishedBotChat } from './bot-finished-chat-close'
import { botOfSession } from './bot-session-tabs'
import { createBotIdleItemChatRouter } from './bot-idle-item-chat'
import { botSessionAgent } from './bot-preamble'
import { noteBotGroupMemberReply } from './bot-group-latest'

/** A bot session's turn ended, its work too: settle the request it answered. */
export function botTurnEnded(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  ended?: TurnEndedVerdict
): void {
  void import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    .then(({ settleBotRequestTurn }) => settleBotRequestTurn(runtime, sessionId, turnId, ended))
    .catch((error: unknown) => console.warn('[bots] could not settle a bot request turn', error))
    .finally(() => {
      const bot = botOfSession(runtime.bots, sessionId, getStructuredAgentSessionHost())
      if (bot) {
        void closeFinishedBotChat(runtime, bot.id, sessionId, 'task').catch((error: unknown) =>
          console.warn('[bots] could not close finished task chat', error)
        )
      }
    })
}

/** A bot session's reply is final: raise its group room and note the reply there. */
function botTurnReplied(runtime: OrcaRuntimeService, sessionId: string, turnId: string): void {
  if (!isBotGroupMemberSession(sessionId)) {
    return
  }
  const readSince = captureFolderWorkspaceReads()
  let views: ReturnType<WorkspaceViewers['trackViews']> | undefined
  let verified = false
  const warn = (error: unknown) => console.warn('[bot-groups] could not mark a room unread', error)
  const note = (id: string, at: number, retry: boolean) => {
    verified = true
    try {
      const key = folderWorkspaceKey(id)
      const workspace = retry ? runtime.requireStore?.().getFolderWorkspace?.(id) : undefined
      if (views?.seen(key) || (workspace && readSince(workspace))) {
        return
      }
      const facts = runtime.sidebarFacts
      if (facts) {
        facts.sortStamps.noteWorkspaceNews(key, at)
      } else {
        void runtime
          .updateFolderWorkspace(id, {
            isUnread: true,
            lastActivityAt: Math.max(at, workspace?.lastActivityAt ?? 0)
          })
          .catch(warn)
      }
    } catch (error) {
      warn(error)
    } finally {
      views?.dispose()
    }
  }
  const reply = noteBotGroupMemberReply(runtime, sessionId, turnId, note)
  if (!verified) {
    views = runtime.sidebarFacts?.workspaceViewers?.trackViews()
  }
  void reply
    .catch((error: unknown) =>
      console.warn('[bot-groups] could not note a reply for the sidebar', error)
    )
    .finally(() => views?.dispose())
}

/** Bot session work the runtime base needs but only the whole runtime can do. */
export type BotSessionHooks = {
  turnEnded: (sessionId: string, turnId: string, ended?: TurnEndedVerdict) => void
  turnReplied: (sessionId: string, turnId: string) => void
  /** A chat's request failed; only a bot's tells its senders why. */
  requestFailed: (failure: StructuredAgentSessionRequestFailure) => void
  groupRoomOf: (sessionId: string) => BotGroupRoomOfSession | null
  /** What a bot's other chats did lately, for a turn of one of its chats the owner may hear it in. */
  recentChats: (botId: string, sessionId: string) => Promise<BotRecentChatsSection | null>
  /** The turn's own notes (`BotTurnNotes.turnNote`), for a turn starting now. */
  unansweredQuestionNote: BotTurnNoteRead
  /** A bot's chats on this host, closed ones too, each with whether it takes mail. */
  chatsOf: (bot: Bot, sessionId: string) => Promise<BotChatRow[]>
  /** Stores an owner item change's mail for its chat; true once nothing is owed. */
  sendItemMail: (mail: BotItemMail) => Promise<boolean>
}

export function botSessionHooks(runtime: OrcaRuntimeService): BotSessionHooks {
  const bots = createBotLookupIndex(() => runtime.bots.list())
  const routeIdleItem = createBotIdleItemChatRouter()
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      getOrchestrationDb: () => runtime.getOrchestrationDb(),
      getExistingOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
      listAutomationRuns: () => runtime.listAutomationRuns(),
      showAutomation: (id) => runtime.showAutomation(id),
      lookAround: {
        botOfLook: (sessionId) => runtime.lookAround.botOfLook(sessionId),
        botOfTidyUp: (sessionId) => runtime.lookAround.botOfTidyUp(sessionId)
      }
    }),
    agent: (botId, sessionId) => {
      const bot = bots.byId(botId)
      return bot
        ? botSessionAgent(bot.agent, readAgentSessionRecordStore()?.getRecord(sessionId)?.provider)
        : undefined
    },
    recentChats: (botId, sessionId, agent) =>
      import('./bot-recent-chats').then(({ readBotRecentChats }) =>
        readBotRecentChats(runtime, botId, sessionId, agent)
      ),
    activeWork: (botId, scope, agent) =>
      import('./bot-active-work-read').then(({ readBotActiveWork }) =>
        readBotActiveWork(runtime, botId, scope, agent)
      ),
    endedTurns: async (sessionId) =>
      (
        await (
          await (await import('./bot-chat-session')).requireStructuredHost(runtime)
        ).journalReads(sessionId)
      ).endedTurnCount(),
    bot: (botId) => runtime.bots.list().find((bot) => bot.id === botId) ?? null,
    routeIdleItems: (botId, sessionId, candidates) => {
      const bot = bots.byId(botId)
      const records = bot ? readAgentSessionRecordStore() : null
      return bot && records
        ? routeIdleItem(bot, records, sessionId, candidates, runtime.bots.list())
        : undefined
    },
    isLookOpening: (botId, sessionId, clientMessageId) =>
      isRegisteredLookOpening(runtime, botId, sessionId, clientMessageId)
  })
  return {
    turnEnded: (sessionId, turnId, ended) => botTurnEnded(runtime, sessionId, turnId, ended),
    turnReplied: (sessionId, turnId) => botTurnReplied(runtime, sessionId, turnId),
    requestFailed: (failure) =>
      void import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
        .then(({ settleBotRequestFailure }) => settleBotRequestFailure(runtime, failure))
        .catch((error: unknown) =>
          console.warn('[bots] could not settle a failed bot request', error)
        ),
    groupRoomOf: (sessionId) => botGroupRoomOfSession(runtime, sessionId),
    recentChats: notes.recentChats,
    unansweredQuestionNote: notes.turnNote,
    chatsOf: async (bot, sessionId) => {
      const { readBotChats } = await import('../runtime/rpc/methods/bots-chats')
      return readBotChats(runtime, bot, sessionId, true)
    },
    sendItemMail: async (mail) => {
      const { sendBotItemMail } = await import('../runtime/rpc/methods/bots-items-mail')
      return sendBotItemMail(runtime, mail)
    }
  }
}
