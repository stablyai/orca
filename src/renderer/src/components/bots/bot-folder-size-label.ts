import type { Translate } from '@/i18n/use-translate'
import type { BotSidebarSelectionEntry } from './sidebar/ordering/use-bot-sidebar-selection'

export function botFolderSizeLabel(members: readonly BotSidebarSelectionEntry[], t: Translate) {
  const count = members.length
  return members.some((entry) => entry.kind === 'group')
    ? t('bots.folders.items', '{{count}} items', { count, defaultValue_one: '{{count}} item' })
    : t('bots.folders.size', '{{count}} bots', { count, defaultValue_one: '{{count}} bot' })
}
