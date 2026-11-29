// A bot taking back its open question on an item. When another of its chats withdraws it, the write
// records whether the item's chat was confirmed closed (unknown is not closed): only then does the
// mail that falls back to the withdrawing chat stay a note there. A chat that closes after the write,
// or one Orca could not read, leaves the work it held to the chat its mail falls back to, which that
// mail wakes.
import type { BotItemWriteOutcome } from '../../../bots/bot-items-input'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { BotItemWriter } from './bots-items-caller'
import { botChatKnownClosedToMail } from './bots-chats'

export async function withdrawItemAsk(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost' | 'getOrchestrationDb'>,
  store: Pick<BotItemsRemote, 'withdrawAsk'>,
  item: BotItemRecord,
  ask: number,
  reason: string,
  writer: Pick<BotItemWriter, 'bot' | 'actor'>
): Promise<BotItemWriteOutcome> {
  const itemChatClosed =
    writer.actor.chatId !== item.chatId &&
    writer.bot.id === item.ownerBotId &&
    (await botChatKnownClosedToMail(runtime, item.chatId))
  return store.withdrawAsk(item.uid, ask, reason, writer.actor, Date.now(), itemChatClosed)
}
