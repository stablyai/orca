// What the owner typed into the bot's chats and never sent: the old chats go with the bot, so the
// new one is told in its first note.
import { extractUserMessagePlainText } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-eligibility'
import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  isUnsettledQueuedMessage,
  queuedByPersonInOrca
} from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import type { BotMoveHeldMail } from './bot-move-package-records'
import { botMoveBotChats } from './bot-move-source-chats'

/** Read only: a canceled move leaves them where they are. A queue that can't be read stops the move. */
export async function botMoveUnsentMessages(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<BotMoveHeldMail> {
  const unsent: BotMoveHeldMail = []
  const records = await botMoveBotChats(runtime, bot)
  if (records.length === 0) {
    return unsent
  }
  const host = await requireStructuredHost(runtime)
  for (const { sessionId, conversationName } of records) {
    const { journal } = await host.conversation(sessionId)
    for (const card of await journal.queuedMessages.list()) {
      const body = extractUserMessagePlainText(card.body)
      if (isUnsettledQueuedMessage(card) && queuedByPersonInOrca(card) && body) {
        unsent.push({
          handle: sessionId,
          id: card.messageId,
          from: 'your owner',
          subject: conversationName ? `Unsent in ${conversationName}` : 'Unsent',
          body,
          type: 'queued message',
          at: card.sentAt ? new Date(card.sentAt).toISOString() : 'time unknown'
        })
      }
    }
  }
  return unsent
}
