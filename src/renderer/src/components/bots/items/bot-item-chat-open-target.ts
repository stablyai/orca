import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { BotItemChatOpenTargetResult } from '../../../../../shared/rpc-contract/bots-items-params'

/** Resolves an item's Chat link at the click: its chat while reachable, else the bot's current Home
 *  Chat, as item mail routes (`bots.items.chatOpenTarget`). Null when the host does not answer in
 *  time or the method is missing, so the caller opens the link's own target as before. */
export async function resolveBotItemChatOpenTarget(
  bot: BotRef,
  chatId: string,
  timeoutMs = 2000
): Promise<BotItemChatOpenTargetResult | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
  try {
    return await Promise.race([
      callBotRpc<BotItemChatOpenTargetResult>(bot, 'bots.items.chatOpenTarget', {
        botId: bot.id,
        chatId
      }).catch(() => null),
      timeout
    ])
  } catch {
    return null
  }
}
