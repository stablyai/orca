// A new bot's first run: its rules ride Home Chat's setup turns until a real turn completes there.
import type { Bot } from '../../../shared/bot-types'
import type { BotFirstRun } from './bot-turn-context-types'
import { realTurnCompleted } from './bot-turn-rows'

type FirstRunBot = Pick<Bot, 'firstRun' | 'chatSessionId'>

export function botFirstRun(
  botById: (botId: string) => FirstRunBot | undefined,
  endFirstRun: (botId: string) => Promise<void>
): BotFirstRun {
  /** Only a new bot's Chat runs first run; its automations and threads run in the same home without. */
  const inFirstRun = (bot: FirstRunBot | undefined, sessionId: string): bot is FirstRunBot =>
    bot?.firstRun === true && bot.chatSessionId === sessionId
  return {
    active: (botId, sessionId) => inFirstRun(botById(botId), sessionId),
    turnReplied: (botId, sessionId, turnId, readItems) => {
      const bot = botById(botId)
      if (!inFirstRun(bot, sessionId)) {
        return null
      }
      return readItems(null)
        .then((journal) => (realTurnCompleted(journal, turnId) ? endFirstRun(botId) : undefined))
        .catch(() => {})
    }
  }
}
