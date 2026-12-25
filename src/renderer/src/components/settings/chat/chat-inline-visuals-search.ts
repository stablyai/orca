import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatInlineVisualsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-inline-visuals',
  title: translate('components.settings.nativeChat.inlineVisualsTitle', 'Inline visuals'),
  description: translate(
    'components.settings.nativeChat.inlineVisualsCopy',
    'Let agents include charts, diagrams and mockups in new chats.'
  )
}))
