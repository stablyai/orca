// Whether a Home Chat still belongs to the bot's agent. An in-chat switch keeps the chat; a Settings
// change does not, so mail must not keep waking the provider the bot left.
import type { Bot } from '../../shared/bot-types'
import { botHomeAgent, botHomeOfSession, type BotHomeOf } from '../../shared/bots/bot-home-of'

export type BotHomeProviderRecord = {
  provider: string
  providerSwitchedAtFence?: number
}

/** True when opening this Home would retire it for a chat on the bot's current agent. */
export function botHomeRetiredByAgentChange(
  bot: Pick<Bot, 'agent' | 'chatAgent' | 'shares'>,
  of: BotHomeOf,
  record: BotHomeProviderRecord
): boolean {
  const switchedInChat = record.providerSwitchedAtFence !== undefined
  const recordedAgent = botHomeAgent(bot, of)
  if (recordedAgent === bot.agent && (record.provider === bot.agent || switchedInChat)) {
    return false
  }
  const legacySwitchedInChat = recordedAgent === undefined && switchedInChat
  return record.provider !== bot.agent && !legacySwitchedInChat
}

/** The Home `sessionId` belongs to when that chat would be retired for the bot's current agent. */
export function retiredBotHomeOf(
  bot: Pick<Bot, 'agent' | 'chatAgent' | 'chatSessionId' | 'shares'>,
  sessionId: string,
  record: BotHomeProviderRecord | null,
  rootOf: (sessionId: string) => string = (id) => id
): BotHomeOf | null {
  if (!record) {
    return null
  }
  const of = botHomeOfSession(bot, sessionId, rootOf)
  return of && botHomeRetiredByAgentChange(bot, of, record) ? of : null
}
