import type { Bot } from '#shared/bot-types'
import type { Translate } from '@/i18n/use-translate'

/** Whether the bot is still another owner's, while somebody else is signed in on its computer: it rests, and
 *  nothing of it opens or shows but its name and whose it is. */
export function isOthersBot(bot: Pick<Bot, 'belongsTo'>): boolean {
  return bot.belongsTo !== undefined
}

/** Null for a bot that isn't. */
export function othersBotText(t: Translate, bot: Pick<Bot, 'belongsTo'>): string | null {
  return bot.belongsTo === undefined
    ? null
    : t('bots.row.belongsTo', 'Belongs to {{name}}', { name: bot.belongsTo })
}
