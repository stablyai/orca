import { BotItemError } from '../../../../../bots/bot-item-error'
import { botMailSession } from '../../../../../bots/bot-mail-chat'
import type { BotItemBotActor } from '../../../../../bots/bot-items-input'
import type { BotItemsRemote } from '../../../../../bots/bot-items-ops'
import type { BotItemHandoffMail, BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { Bot } from '../../../../../../shared/bot-types'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { sessionAddress, showConversationTab } from './bot-request-conversation'

export type ItemHandoff = { item: BotItemRecord; itemOwner: BotItemBotActor; items: BotItemsRemote }

export function handoffInProgress(): OrchestrationError {
  return new OrchestrationError(
    'delivery_in_progress',
    'This item handoff is still being delivered. Read the item before trying again.',
    { effectsApplied: false, retryable: true }
  )
}

/** The write and its exact mail are durable before either chat can act on the transfer. */
export function stageItemHandoff(
  runtime: OrcaRuntimeService,
  { item, itemOwner, items }: ItemHandoff
) {
  let owed = false
  return {
    async move(chat: { id: string; title: string }, mail: BotItemHandoffMail) {
      try {
        const eventId = await items.moveChat(item.uid, item.version, itemOwner, chat, mail)
        owed = true
        runtime.botItems.chatMoved(item)
        return eventId
      } catch (error) {
        if (!(error instanceof BotItemError) || error.code === 'items_unavailable') {
          owed = true
        }
        throw error
      }
    },
    markSent: (eventId: number) => {
      void items.markMailSent([], [eventId]).catch(console.warn)
    },
    keepOnFailure: (error: unknown) => {
      if (owed && !(error instanceof OrchestrationError && error.code === 'bot_paused')) {
        void runtime.botItems.sendOwedMail().catch(console.warn)
      }
      return owed
    }
  }
}

/** Replays a reserved send through the same mail admission after quit or a lost worker response. */
export async function recoverItemHandoff(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  mail: BotItemHandoffMail
): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  if (db.getMessageById(mail.id)) {
    return true
  }
  const session = await botMailSession(runtime, bot, chatId)
  if (db.getMessageById(mail.id)) {
    return true
  }
  if (
    !runtime.bots.enabled() ||
    !runtime.bots.list().some((entry) => entry.id === bot.id && !entry.paused)
  ) {
    return false
  }
  if (db.getBotRequest(mail.id)?.to_bot_id !== bot.id) {
    throw new Error('The item handoff has no matching request reservation.')
  }
  const addressedSession = runtime.botItems.chatRootOf(session)
  const message = db.admitReservedBotRequest({
    ...mail,
    runId: mail.runId && db.getRun(mail.runId) ? mail.runId : undefined,
    to: sessionAddress(addressedSession),
    addressedSession
  })
  runtime.notifyMessageArrived(message.to_handle, message.type)
  if (session === chatId) {
    await showConversationTab(runtime, bot, session)
  }
  return true
}

export function itemHandoffMailFromEvent(data: Record<string, unknown>): BotItemHandoffMail | null {
  const mail = data.mail
  if (
    !mail ||
    typeof mail !== 'object' ||
    !('id' in mail && typeof mail.id === 'string') ||
    !('from' in mail && typeof mail.from === 'string') ||
    !('to' in mail && typeof mail.to === 'string') ||
    !('subject' in mail && typeof mail.subject === 'string') ||
    !('toBotId' in mail && typeof mail.toBotId === 'string')
  ) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveChat persists the prepared mail inside an internal event.
  return mail as BotItemHandoffMail
}
