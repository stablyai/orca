// Who may move a person's Home: a caller acting from that person's Home, by /clear root.
import type { Bot } from '../../shared/bot-types'
import { botHomeOfSession, sameBotHome, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { InvalidArgumentError } from '../runtime/rpc/core'
import type { BotChatHost } from './bot-chat-session'
import { botHomeRootOf } from './bot-home-chat-name'

export function assertCallerHomeOf(
  host: BotChatHost,
  bot: Bot,
  of: BotHomeOf,
  callerSessionId: string | null,
  action: string
): void {
  if (callerSessionId === null) {
    return
  }
  const callerOf = botHomeOfSession(bot, callerSessionId, botHomeRootOf(host))
  if (!callerOf || !sameBotHome(callerOf, of)) {
    throw new InvalidArgumentError(`Only the bot’s own Home Chat can ${action}.`)
  }
}
