import type { Bot } from '#shared/bot-types'
import type { Translate } from '@/i18n/use-translate'

/** Still another owner's while somebody else is signed in there: only its name and whose it is show. */
export function isOthersBot(bot: Pick<Bot, 'belongsTo'>): boolean {
  return bot.belongsTo !== undefined
}

export function othersBotText(t: Translate, bot: Pick<Bot, 'belongsTo'>): string | null {
  return bot.belongsTo === undefined
    ? null
    : t('bots.row.belongsTo', 'Belongs to {{name}}', { name: bot.belongsTo })
}
