// An agent's `[words](chat:<id>)`: the bot's host opens that chat (`bots.chats.open`, as
// `orca bot chats open` does), then this window shows it, as an item card's Chat button does.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callBotRpc } from '@/lib/bot-hosts'
import { sayUnreachable } from '@/lib/bot-link-open-feedback'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../../shared/bot-types'
import { runBotItemLinkOpen } from '../items/opening/bot-item-open'
import { openBotSession } from './bot-session-open'

export function openBotChatLink(bot: Bot, chatId: string): Promise<void> {
  return runBotItemLinkOpen([bot.hostId, bot.id, 'chat', chatId], async (signal) => {
    // The host refuses a chat it can't find or give a tab back (closed for good, or another bot's).
    const opened = await callBotRpc<{ sessionId: string }>(bot, 'bots.chats.open', {
      botId: bot.id,
      chatId
    }).catch((error: unknown) =>
      error instanceof RuntimeRpcCallError && error.code === 'invalid_argument' ? null : undefined
    )
    if (signal.aborted) {
      return
    }
    if (opened === undefined) {
      sayUnreachable([bot.hostId])
    } else if (opened === null) {
      toast.info(
        translate('bots.deepLink.chatMissing', "That chat is closed or isn't on this computer.")
      )
    } else {
      openBotSession(bot, opened.sessionId)
    }
  })
}
