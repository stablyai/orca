import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Bot } from '#shared/bot-types'
import { othersBotText } from './others-bot'

/** Whether this bot opens nowhere, as it waits for its new owner. Then it is said here why, in the words of its
 *  row, so whatever asked for the bot has nothing more to say. */
export function saysWhyBotIsClosed(bot: Pick<Bot, 'id' | 'name' | 'belongsTo' | 'waitsForTool'>) {
  const why = othersBotText(translate, bot)
  if (why === null) {
    return false
  }
  toast(bot.name, { id: `closed-bot:${bot.id}`, description: why })
  return true
}
