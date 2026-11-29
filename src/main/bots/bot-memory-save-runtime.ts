// The memory-save watch as the runtime wires it: this host's ledger, its bot chats and its queue.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Bot } from '../../shared/bot-types'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredAgentSessionSendBlock } from '../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { botGroupRoomOfSession } from './bot-group-runtime'
import { botMemorySaveLedgerFile, createBotMemorySaveLedger } from './bot-memory-save-ledger'
import {
  BOT_MEMORY_SAVE_PROMPT,
  botMemorySaveChatBot,
  createBotMemorySaveWatch,
  type BotMemorySaveWatch
} from './bot-memory-save-watch'
import { isBotOwnChat } from './bot-own-chat'
import { findLinksForSession } from '../external-conversations/external-conversation-links'
import { botOfSession } from './bot-session-tabs'

export function runtimeBotMemorySaveWatch(runtime: OrcaRuntimeService): BotMemorySaveWatch {
  const answersConnector = (botId: string, sessionId: string): boolean => {
    try {
      return findLinksForSession(runtime.requireStore(), sessionId).some(
        ({ link }) => link.bot?.botId === botId
      )
    } catch {
      return false
    }
  }
  const host = async () => (await import('./bot-chat-session')).requireStructuredHost(runtime)
  const chatBot = (bot: Bot | null, sessionId: string) =>
    botMemorySaveChatBot({
      bot,
      sessionId,
      answersConnector: (botId) => answersConnector(botId, sessionId),
      ownChat: () => {
        const store = readAgentSessionRecordStore()
        const record = store?.getRecord(sessionId)
        return Boolean(
          store &&
          record &&
          isBotOwnChat(record, runtime.getOrchestrationDb(), store) &&
          botGroupRoomOfSession(runtime, sessionId) === null &&
          runtime.lookAround.botOfLook(sessionId) === null &&
          runtime.lookAround.botOfTidyUp(sessionId) === null
        )
      }
    })
  return createBotMemorySaveWatch({
    ledger: createBotMemorySaveLedger(botMemorySaveLedgerFile(getCanonicalUserDataPath())),
    ownChatBot: (sessionId) => chatBot(botOfSession(runtime.bots, sessionId), sessionId),
    contextUsage: async (sessionId) =>
      (await (await host()).journalReads(sessionId)).contextUsage(),
    idle: async (sessionId) => {
      const structured = await host()
      const work = await structured.currentWorkAtRest(sessionId)
      if (
        !work ||
        work.activeTurnId() !== null ||
        work.working() ||
        work.hasActionablePrompt() ||
        work.queueState().owedEnteredSubmissions.length > 0 ||
        structuredAgentSessionSendBlock(structured.deps.store.getRecord(sessionId))
      ) {
        return false
      }
      // A person or mail already waiting goes first; the save waits for the next idle turn end.
      const cards = await (await structured.conversation(sessionId)).journal.queuedMessages.list()
      return cards.every((card) => card.state !== 'waiting' && card.state !== 'returned')
    },
    send: async (botId, sessionId, memorySave, afterTurnId) => {
      const { runtimeBotChats } = await import('./bot-chat-session')
      const { outcome } = await runtimeBotChats(runtime).sendToSession(
        botId,
        sessionId,
        BOT_MEMORY_SAVE_PROMPT,
        undefined,
        {
          kind: 'memory-save',
          memorySave,
          afterTurnId,
          // Read again under the bot's lock: its Home, pause and links as they are now.
          eligible: (bot) => chatBot(bot, sessionId) === botId
        }
      )
      return outcome.kind === 'refused' ? 'refused' : 'admitted'
    },
    warn: (message, error) => console.warn(message, error)
  })
}
