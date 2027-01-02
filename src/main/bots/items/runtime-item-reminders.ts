import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { isRunningAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isRootTurnRecord, turnMessages } from '../turns/bot-turn-messages'
import { mailIdsOf } from '../turns/bot-turn-window'
import { requireStructuredHostUnlessShuttingDown } from '../hosts/bot-structured-host'
import { ItemReminders } from './bot-item-reminders'

export function installItemReminders(runtime: OrcaRuntimeService) {
  const botId = process.env.ORCA_NATIVE_ITEM_REMINDER_BOT
  const profile = process.env.ORCA_NATIVE_ITEM_REMINDER_PROFILE
  if (!botId || !profile || process.env.ORCA_ITEM_REMINDER_PRODUCER !== 'native-only') {
    return
  }
  const items = runtime.parts.bots.botItems
  const queue = new ItemReminders({
    botId,
    store: items.reminderStore(runtime.parts.orchestration.orchestrationDbPath()),
    enabled: () => profile === getProfileUserDataPath() && runtime.parts.bots.records.enabled(),
    outbox: () => items.existingStore(false),
    db: () => {
      if (profile !== getProfileUserDataPath()) {
        throw new Error('Item reminder profile changed')
      }
      return runtime.parts.orchestration.getOrchestrationDb()
    },
    resolve: (event) => {
      if (profile !== getProfileUserDataPath() || !runtime.parts.bots.records.enabled()) {
        return null
      }
      return items.threadOf(event)
    },
    removed: (event) => items.threadRemoved(event.botId, event.binding),
    current: async (uid, eventId) => {
      const revision = items.itemWrites.itemsRevision([uid])
      const item = await items.store(false).getForReminder(uid, eventId)
      if (!items.itemWrites.itemsUnchanged(revision)) {
        throw new Error('Item changed during reminder admission')
      }
      return item
    },
    recipient: async (event) => {
      const { botChatTakingMailNow } =
        await import('../../runtime/rpc/methods/bots/chats/chat-reach')
      await requireStructuredHostUnlessShuttingDown(runtime)
      return () => {
        const bot = runtime.parts.bots.records.list().find((b) => b.id === event.botId)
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
        observedAt: turn.observedAt,
        exclusive: messages.length === 1,
        mailIds: messages.flatMap((message) => mailIdsOf(message.body))
      }
    },
    wake: (to, retryId) => runtime.parts.mail.wakeItemReminder(to, retryId)
  })
  items.reminders = queue
  queue.start()
}
