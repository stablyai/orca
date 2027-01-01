import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botGroupRoomOfSession } from '../groups/bot-group-runtime'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { captureFolderWorkspaceReads } from '../../persistence/restoring-sessions/folder-workspace-write-options'
import type { ReplyOwnerVerified } from '../groups/bot-group-write-retry'
import type { BotGroupRoomOfSession } from '../../runtime/agent-session/lifecycle/structured-agent-session-mobile-attention'
import { mailItemUids } from '../items/bot-item-report-fact'
import type { BotTurnNoteRead } from '../items/bot-idle-items-note'
import { isRegisteredLookOpening } from '../look-around/bot-look-around-runtime'
import { type BotWriterLines, createBotWriterLines } from './bot-writer-line'
import { createBotTurnAudience } from './bot-turn-audience'
import { type BotTurnNotes, createBotTurnNotes } from './bot-turn-notes'
import type { Bot } from '../../../shared/bot-types'
import { createBotLookupIndex } from '../../../shared/bots/core/bot-lookup-index'
import type { BotChatRow } from '../../../shared/bots/chats/bot-chat-row'
import type { BotItemMail } from '../items/bot-items-schema'
import type { TurnEndedVerdict } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { StructuredAgentSessionRequestFailure } from '../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeFinishedBotChat } from '../chats/bot-finished-chat-close'
import { botOfSession } from '../chats/bot-session-tabs'
import { createBotIdleItemChatRouter } from '../chats/bot-idle-item-chat'
import { botSessionAgent } from './bot-preamble'
import { loadedBotGroups } from '../groups/bot-group-runtime-registry'
import { settleRefusedGroupSwitch } from '../groups/bot-group-stopped-turn'
import { noteBotGroupMemberReply, type ReplyTurnCallbacks } from '../groups/bot-group-latest'
import {
  effectiveGroupMultiAgentNotificationMode,
  readReplyingBotNotificationMode
} from '../groups/bot-group-notification-policy'
import {
  flushDeferredGroupUnreadIfSettled,
  recordDeferredGroupUnread,
  scheduleGroupRoomUnread
} from '../groups/bot-group-deferred-unread'

/** A bot session's turn ended, its work too: settle the request it answered. */
export function botTurnEnded(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  ended?: TurnEndedVerdict
): void {
  void import('../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    .then(({ settleBotRequestTurn }) => settleBotRequestTurn(runtime, sessionId, turnId, ended))
    .catch((error: unknown) => console.warn('[bots] could not settle a bot request turn', error))
    .finally(() => {
      if (isBotGroupMemberSession(sessionId)) {
        const groups = loadedBotGroups(runtime, sessionId)
        const seat = groups?.store.memberOf(sessionId)
        if (groups && seat) {
          flushDeferredGroupUnreadIfSettled(groups, seat.group.id, seat.threadId, {
            excludeSessionId: sessionId,
            replyingBotId: seat.member.botId
          })
        }
      }
      const bot = botOfSession(
        runtime.parts.bots.records,
        sessionId,
        getStructuredAgentSessionHost()
      )
      if (bot) {
        void closeFinishedBotChat(runtime, bot.id, sessionId, 'task').catch((error: unknown) =>
          console.warn('[bots] could not close finished task chat', error)
        )
      }
    })
}

/** A bot session's reply is final: raise its group room and note the reply there. */
function botTurnReplied(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  placed?: Promise<void>
): void {
  if (!isBotGroupMemberSession(sessionId)) {
    return
  }
  const readSince = captureFolderWorkspaceReads()
  const views = runtime.parts.sidebar.sidebarFacts?.workspaceViewers?.trackViews()
  let viewsOwnedByTracker = false
  let deferredToFinalCompletion = false
  let replyingBotId: string | undefined
  const note: ReplyOwnerVerified = (groups, group, at, delayed) => {
    const record = groups.db.botGroups.records.readBotGroupRecord(group.id)
    const fullGroup = record === 'missing' || record === 'unreadable' ? undefined : record
    const seat = groups.store.memberOf(sessionId)
    replyingBotId = seat?.member.botId
    const botOverride = readReplyingBotNotificationMode(runtime, fullGroup, seat?.threadId, {
      replyingBotId,
      sessionId
    })
    const mode = effectiveGroupMultiAgentNotificationMode(runtime, fullGroup, botOverride)
    if (mode === 'final-completion') {
      deferredToFinalCompletion = true
      return
    }
    viewsOwnedByTracker = true
    scheduleGroupRoomUnread({ runtime, groups, group, sessionId, at, delayed, readSince, views })
  }
  const callbacks: ReplyTurnCallbacks = {
    onSettled: (groups, { groupId, threadId, endedAt, wokenCount, hasReply }) => {
      if (!deferredToFinalCompletion) {
        return
      }
      const record = groups.db.botGroups.records.readBotGroupRecord(groupId)
      if (record === 'missing' || record === 'unreadable') {
        return
      }
      if (hasReply) {
        viewsOwnedByTracker = true
        recordDeferredGroupUnread(groups, {
          groupId,
          threadId,
          folderWorkspaceId: record.folderWorkspaceId,
          at: endedAt,
          sessionId,
          botId: replyingBotId,
          readSince,
          views
        })
      }
      flushDeferredGroupUnreadIfSettled(groups, groupId, threadId, {
        excludeSessionId: sessionId,
        replyingBotId,
        wokenCount
      })
    },
    onRecovery: (groups, intent) => {
      if (deferredToFinalCompletion && !viewsOwnedByTracker) {
        viewsOwnedByTracker = true
        groups.deferredUnread.parkIntent(intent.reply, {
          sessionId,
          botId: replyingBotId,
          readSince,
          views
        })
      }
    },
    onFinalized: () => {
      if (!viewsOwnedByTracker) {
        views?.dispose()
      }
    }
  }
  void noteBotGroupMemberReply(runtime, sessionId, turnId, note, placed, callbacks).catch(
    (error: unknown) => console.warn('[bot-groups] could not note a reply for the sidebar', error)
  )
}

/** Bot session work the runtime base needs but only the whole runtime can do. */
export type BotSessionHooks = {
  turnEnded: (sessionId: string, turnId: string, ended?: TurnEndedVerdict) => void
  turnReplied: (sessionId: string, turnId: string, placed?: Promise<void>) => void
  /** A chat's request failed; only a bot's tells its senders why. */
  requestFailed: (failure: StructuredAgentSessionRequestFailure) => void
  groupRoomOf: (sessionId: string) => BotGroupRoomOfSession | null
  /** What a bot's other chats did lately, for a turn of one of its chats the owner may hear it in. */
  recentChats: BotTurnNotes['recentChats']
  /** The turn's own notes (`BotTurnNotes.turnNote`), for a turn starting now. */
  unansweredQuestionNote: BotTurnNoteRead
  writerLines: BotWriterLines
  /** A bot's chats on this host, closed ones too, each with whether it takes mail. */
  chatsOf: (bot: Bot, sessionId: string) => Promise<BotChatRow[]>
  /** Stores an owner item change's mail for its chat; true once nothing is owed. */
  sendItemMail: (mail: BotItemMail) => Promise<boolean>
}

export function botSessionHooks(runtime: OrcaRuntimeService): BotSessionHooks {
  const bots = createBotLookupIndex(() => runtime.parts.bots.records.list())
  const routeIdleItem = createBotIdleItemChatRouter()
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      parts: {
        orchestration: {
          getOrchestrationDb: () => runtime.parts.orchestration.getOrchestrationDb(),
          getExistingOrchestrationDb: () => runtime.parts.orchestration.getExistingOrchestrationDb()
        },
        commands: {
          automations: {
            listRuns: () => runtime.parts.commands.automations.listRuns(),
            show: (id) => runtime.parts.commands.automations.show(id)
          }
        }
      },
      lookAround: {
        botOfLook: (sessionId) => runtime.parts.bots.lookAround.botOfLook(sessionId),
        botOfTidyUp: (sessionId) => runtime.parts.bots.lookAround.botOfTidyUp(sessionId)
      }
    }),
    agent: (botId, sessionId) => {
      const bot = bots.byId(botId)
      return bot
        ? botSessionAgent(bot.agent, readAgentSessionRecordStore()?.getRecord(sessionId)?.provider)
        : undefined
    },
    recentChats: (botId, sessionId, agent) =>
      import('../chats/bot-recent-chats').then(({ readBotRecentChats }) =>
        readBotRecentChats(runtime, botId, sessionId, agent)
      ),
    activeWork: (botId, scope, turn) =>
      import('../work/bot-active-work-read').then(({ readBotActiveWork }) =>
        readBotActiveWork(runtime, botId, scope, turn)
      ),
    bot: (botId) => runtime.parts.bots.records.list().find((bot) => bot.id === botId) ?? null,
    choices: (botId) => runtime.parts.bots.records.workChoices(bots.byId(botId) ?? null),
    routeIdleItems: (botId, sessionId, candidates) => {
      const bot = bots.byId(botId)
      const records = bot ? readAgentSessionRecordStore() : null
      return bot && records
        ? routeIdleItem(bot, records, sessionId, candidates, runtime.parts.bots.records.list())
        : undefined
    },
    mailItemUids: (from) => mailItemUids(runtime.parts.orchestration.getOrchestrationDb(), from),
    isLookOpening: (botId, sessionId, clientMessageId) =>
      isRegisteredLookOpening(runtime, botId, sessionId, clientMessageId)
  })
  return {
    turnEnded: (sessionId, turnId, ended) => botTurnEnded(runtime, sessionId, turnId, ended),
    turnReplied: (sessionId, turnId, placed) => botTurnReplied(runtime, sessionId, turnId, placed),
    requestFailed: (failure) => {
      const groups =
        isBotGroupMemberSession(failure.sessionId) && failure.kind === 'refused-send'
          ? loadedBotGroups(runtime, failure.sessionId)
          : null
      if (groups) {
        void settleRefusedGroupSwitch(groups, failure).catch((error: unknown) =>
          console.warn('[bot-groups] could not settle a refused switch', error)
        )
      }
      void import('../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
        .then(({ settleBotRequestFailure }) => settleBotRequestFailure(runtime, failure))
        .catch((error: unknown) =>
          console.warn('[bots] could not settle a failed bot request', error)
        )
    },
    groupRoomOf: (sessionId) => botGroupRoomOfSession(runtime, sessionId),
    recentChats: notes.recentChats,
    unansweredQuestionNote: notes.turnNote,
    writerLines: createBotWriterLines(runtime),
    chatsOf: async (bot, sessionId) => {
      const { readBotChats } = await import('../../runtime/rpc/methods/bots/chats/chat-list')
      return readBotChats(runtime, bot, sessionId, true, 'sessions')
    },
    sendItemMail: async (mail) => {
      const { sendBotItemMail } = await import('../../runtime/rpc/methods/bots/items/items-mail')
      return sendBotItemMail(runtime, mail)
    }
  }
}
