import type { Bot } from '#shared/bot-types'
import type { Translate } from '@/i18n/use-translate'

/** Still another owner's while somebody else is signed in there, or '' while it isn't ready for its new one:
 *  nothing of it shows but its name and that. */
export function isOthersBot(bot: Pick<Bot, 'belongsTo'>): boolean {
  return bot.belongsTo !== undefined
}

export function othersBotText(
  t: Translate,
  { belongsTo, waitsForTool }: Pick<Bot, 'belongsTo' | 'waitsForTool'>
): string | null {
  if (belongsTo === undefined) {
    return null
  }
  if (belongsTo) {
    return t('bots.row.belongsTo', 'Belongs to {{name}}', { name: belongsTo })
  }
  return waitsForTool
    ? t('bots.row.waitingFor', 'Waiting for {{label}}', { label: waitsForTool })
    : t('bots.row.notReady', 'Not ready yet')
}
