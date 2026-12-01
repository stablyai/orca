// Runtime wiring for item-scoped work turns: resolves Home bots, creates/releases background
// item sessions, reads settled turns, and publishes passive Home notes.
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
import { structuredAgentSessionTurnAssistantMessage } from '../../shared/agent-session/requests/structured-agent-session-latest-request'
import { structuredAgentSessionTurnFailureLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import {
  itemTurnHomeNoteBody,
  itemTurnHomeNoteClientMessageId,
  type BotItemTurnReplyNote
} from '../../shared/bots/bot-item-turn-note'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { botItemMailImageBlocks } from '../runtime/orchestration/mailbox/structured-mail/bot-item-mail-images'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeBotSession,
  requireStructuredHost,
  runtimeBotChats,
  startBotSession
} from './bot-chat-session'
import { BotItemTurnRouter } from './bot-item-turn-router'
import { readBotItemTurnSnapshot } from './bot-item-turn-snapshot'
import type { BotItemRecord } from './bot-items-schema'

export type ItemTurnReadResult = {
  reply: string
  error?: string
  messageIds: string[]
}

export type BotItemTurnRouterDeps<TBot extends Pick<Bot, 'id' | 'paused'> = Bot> = {
  resolveHomeBot: (sessionId: string) => { bot: TBot; homeSessionId: string } | null
  isGroupMember: (sessionId: string) => boolean
  isConnectorBound: (sessionId: string) => boolean
  readItem: (
    itemUid: string
  ) => Promise<Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'number' | 'title'> | null>
  readSnapshot: (itemUid: string, oweOwnerReply: boolean) => Promise<string | null>
  startItemSession: (
    bot: TBot,
    item: Pick<BotItemRecord, 'uid' | 'number' | 'title'>
  ) => Promise<string>
  isSessionAlive: (sessionId: string) => boolean
  claimAttachments?: (sessionId: string, message: MessageRow) => Promise<boolean>
  closeUnusedSession: (sessionId: string) => Promise<void>
  releaseSession: (sessionId: string) => Promise<void>
  hasPendingWork: (sessionId: string) => Promise<boolean>
  readTurn: (sessionId: string, turnId: string) => Promise<ItemTurnReadResult | null>
  publishHomeNote: (
    botId: string,
    homeSessionId: string,
    note: BotItemTurnReplyNote
  ) => Promise<void>
  itemReadDeadlineMs?: number
  sessionStartDeadlineMs?: number
  noteRetryDelaysMs?: readonly number[]
}

export function runtimeBotItemTurnRouter(runtime: OrcaRuntimeService): BotItemTurnRouter {
  const chats = runtimeBotChats(runtime)
  return new BotItemTurnRouter({
    resolveHomeBot: (sessionId) => {
      const root = runtime.botItems.chatRootOf(sessionId)
      const bot = runtime.bots
        .list()
        .find(
          (entry) =>
            entry.chatSessionId && runtime.botItems.chatRootOf(entry.chatSessionId) === root
        )
      return bot && bot.chatSessionId ? { bot, homeSessionId: bot.chatSessionId } : null
    },
    isGroupMember: (sessionId) => isBotGroupMemberSession(sessionId),
    isConnectorBound: (sessionId) => {
      try {
        return sessionRepliesInSlack(runtime.requireStore(), sessionId)
      } catch {
        return false
      }
    },
    readItem: (itemUid) => runtime.botItems.store().get(itemUid),
    readSnapshot: (itemUid, oweOwnerReply) =>
      readBotItemTurnSnapshot(runtime.botItems, itemUid, oweOwnerReply),
    startItemSession: async (bot, item) => {
      const sessionId = await startBotSession(runtime, bot, {
        background: true,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] },
        refuseDuringShutdown: true
      })
      void getStructuredAgentSessionHost()
        ?.setUserConversationName(sessionId, `Item #${item.number}: ${item.title}`, 'rename')
        .catch(() => undefined)
      return sessionId
    },
    isSessionAlive: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId) != null,
    claimAttachments: async (sessionId, message) => {
      const store = getAgentSessionAttachmentStore()
      const claim = getAgentSessionAttachmentClaimer()
      if (!store || !claim) {
        return false
      }
      const images = botItemMailImageBlocks(message)
      if (images.length === 0) {
        return true
      }
      await claim(sessionId, { kind: 'message', role: 'user', blocks: images })
      return true
    },
    closeUnusedSession: async (sessionId) => {
      await closeBotSession(runtime, sessionId)
    },
    releaseSession: async (sessionId) => {
      await getStructuredAgentSessionHost()?.releaseIdleSession(sessionId)
    },
    hasPendingWork: async (sessionId) => {
      const db = runtime.getExistingOrchestrationDb?.()
      if (db && db.getStructuredMailSendMailboxesForSession(sessionId).length > 0) {
        return true
      }
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return false
      }
      const history = await host.history({ sessionId, direction: 'tail' })
      return (
        history.ok &&
        history.page.queuedMessages?.some((card) => card.state === 'waiting') === true
      )
    },
    readTurn: async (sessionId, turnId) => {
      const host = await requireStructuredHost(runtime)
      const { snapshot } = await (
        await host.journalReads(sessionId)
      ).operationWindow({ turnIds: [turnId], withoutToolOutput: true })
      const turnRow = snapshot.items.find(
        (item) => item.body.kind === 'turn' && item.body.turnId === turnId
      )
      const turnItemId = turnRow?.itemId ?? turnId
      const reply = structuredAgentSessionTurnAssistantMessage(snapshot.items, turnItemId)
      const error = structuredAgentSessionTurnFailureLine(snapshot.items, turnItemId)
      const messageIds: string[] = []
      for (const item of snapshot.items) {
        if (
          item.turnScope?.kind === 'turn' &&
          item.turnScope.turnItemId === turnItemId &&
          item.body.kind === 'message' &&
          item.body.role === 'user' &&
          item.body.from
        ) {
          const notice = orchestrationMailNotice(item.body.from)
          if (notice) {
            messageIds.push(...notice.messages.map((m) => m.messageId))
          }
        }
      }
      return { reply, ...(error ? { error } : {}), messageIds }
    },
    publishHomeNote: async (botId, _homeSessionId, note) => {
      const host = await requireStructuredHost(runtime)
      const targetHome = await chats.ensure(botId)
      await writeStructuredAgentSessionOrcaNote(
        host,
        targetHome,
        itemTurnHomeNoteClientMessageId(note.deliveryKey),
        itemTurnHomeNoteBody(note)
      )
    }
  })
}
