import type { Translate } from '@/i18n/use-translate'
import type { BotItemStatus } from '../../../../../../shared/bots/items/bot-items'
import { botItemStatusName } from '../../../../../../shared/bots/items/bot-item-status-name'

export { botItemStatusName }

/** A status as a picker offers it: Waiting, which asks what it waits on first, ends in an ellipsis. */
export function botItemPickName(status: BotItemStatus, t: Translate): string {
  return status === 'waiting'
    ? t('bots.items.menu.waiting', 'Waiting…')
    : botItemStatusName(status, t)
}
