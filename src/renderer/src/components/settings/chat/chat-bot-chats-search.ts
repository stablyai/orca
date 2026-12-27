import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatBotChatsTitle = (t: Translate = translate): string =>
  t('components.settings.nativeChat.botChatsTitle', 'Bot chats')

export const getChatBotItemCardsEntry = createLocalizedCatalog(
  () =>
    ({
      targetSectionId: 'chat-bot-item-cards',
      title: translate('components.settings.nativeChat.botItemCardsTitle', 'Item cards'),
      description: translate(
        'components.settings.nativeChat.botItemCardsCopy',
        'Give the bot and you a side each, head its replies with the item they are about, and switch between items.'
      ),
      keywords: searchKeywords([
        ['components.settings.nativeChat.botItemCardsSearchBot', 'bot'],
        ['components.settings.nativeChat.botItemCardsSearchItem', 'item']
      ])
    }) satisfies SettingsSearchEntry
)

export function getChatBotChatsSearchEntries(t?: Translate): SettingsSearchEntry[] {
  return [{ title: getChatBotChatsTitle(t) }, getChatBotItemCardsEntry()]
}
