// A new bot's first run: its rules ride every turn of its Chat until a turn its owner opened there ends.
import type { Bot } from '../../shared/bot-types'
import { BOT_FIRST_RUN_RULES } from './bot-preamble'
import type { BotFirstRun } from './bot-turn-context-types'
import { ownerOpened } from './bot-turn-rows'

type FirstRunBot = Pick<Bot, 'firstRun' | 'chatSessionId' | 'shares'>

export function botFirstRun(
  botById: (botId: string) => FirstRunBot | undefined,
  endFirstRun: (botId: string) => Promise<void>
): BotFirstRun {
  /** Only a new bot's Chat runs first run; its automations and threads run in the same home without. */
  const inFirstRun = (bot: FirstRunBot | undefined, sessionId: string): bot is FirstRunBot =>
    bot?.firstRun === true && bot.chatSessionId === sessionId
  return {
    rules: (botId, sessionId) =>
      inFirstRun(botById(botId), sessionId) ? BOT_FIRST_RUN_RULES : null,
    // Ended by the same turns that are sent the rules, less those whose opener isn't the owner.
    turnReplied: (botId, sessionId, turnId, readItems) => {
      const bot = botById(botId)
      if (!inFirstRun(bot, sessionId)) {
        return null
      }
      return readItems(null)
        .then((journal) => (ownerOpened(journal, turnId, bot) ? endFirstRun(botId) : undefined))
        .catch(() => {})
    }
  }
}
