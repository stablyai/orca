import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { isRunningAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isRootTurnRecord, turnMessages } from './bot-turn-messages'
import { botRequestIdsOf } from './bot-turn-window'
import { requireStructuredHostUnlessShuttingDown } from './bot-structured-host'
import { ItemReminders } from './bot-item-reminders'

export function installItemReminders(runtime: OrcaRuntimeService) {
  const botId = process.env.ORCA_NATIVE_ITEM_REMINDER_BOT
  const profile = process.env.ORCA_NATIVE_ITEM_REMINDER_PROFILE
  if (!botId || !profile || process.env.ORCA_ITEM_REMINDER_PRODUCER !== 'native-only') {
    return
  }
  const items = runtime.botItems
  const queue = new ItemReminders({
    botId,
    enabled: () => profile === getProfileUserDataPath() && runtime.bots.enabled(),
    outbox: () => items.existingStore(false),
    db: () => {
      if (profile !== getProfileUserDataPath()) {
        throw new Error('Item reminder profile changed')
      }
      return runtime.getOrchestrationDb()
    },
    resolve: (event) => {
      if (profile !== getProfileUserDataPath() || !runtime.bots.enabled()) {
        return null
      }
      const bot = runtime.bots.list().find((b) => b.id === event.botId)
      return bot && !bot.paused ? items.threadOf(event) : null
    },
    removed: (event) => items.threadRemoved(event.botId, event.binding),
    current: async (uid, eventId) => {
      const revision = items.itemWrites.itemsRevision([uid])
      const item = await items.store(false).get(uid, eventId)
      if (!items.itemWrites.itemsUnchanged(revision)) {
        throw new Error('Item changed during reminder admission')
      }
      return item
    },
    recipient: async (event) => {
      const { botChatTakingMailNow } = await import('../runtime/rpc/methods/bots-chats')
      await requireStructuredHostUnlessShuttingDown(runtime)
      return () => {
        const bot = runtime.bots.list().find((b) => b.id === event.botId)
        const chat = bot && botChatTakingMailNow(runtime, bot, event.chatId)
        return bot && chat ? { id: bot.id, name: bot.name, sessionId: chat.sessionId } : null
      }
    },
    turn: async (sessionId) => {
      const host = await requireStructuredHostUnlessShuttingDown(runtime)
      const reads = await host.journalReads(sessionId)
      const {
        snapshot: { items: rows, submissions }
      } = await reads.operationWindow({ latestTurns: 1, turnShape: true, indexedOnly: true })
      const turn = rows.findLast(isRootTurnRecord)
      if (!turn || !isRunningAgentJournalTurn(turn.body)) {
        return null
      }
      const messages = turnMessages(rows, submissions, [turn])[0] ?? []
      return {
        id: turn.itemId,
        exclusive: messages.length === 1,
        mailIds: messages.flatMap((message) => botRequestIdsOf(message.body, () => true))
      }
    },
    wake: (to) => runtime.wakeItemReminder(to)
  })
  items.reminders = queue
  queue.start()
}
