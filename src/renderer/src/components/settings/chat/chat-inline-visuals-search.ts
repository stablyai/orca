import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatInlineVisualsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-inline-visuals',
  title: translate('components.settings.nativeChat.inlineVisualsTitle', 'Inline visuals'),
  description: translate(
    'components.settings.nativeChat.inlineVisualsDisplayModeDescription',
    'Choose how inline visuals render in chat. Turning this off also stops asking new chats to create them.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'components.settings.nativeChat.inlineVisualsKeywords.inline',
      'inline'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.inlineVisualsKeywords.visual',
      'visual'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.inlineVisualsKeywords.browser',
      'browser'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.inlineVisualsKeywords.external',
      'external'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.inlineVisualsKeywords.system',
      'system'
    ),
    ...translateSearchKeyword('components.settings.nativeChat.inlineVisualsKeywords.off', 'off'),
    ...translateSearchKeyword(
      'components.settings.nativeChat.inlineVisualsKeywords.disable',
      'disable'
    ),
    ...translateSearchKeyword('components.settings.nativeChat.inlineVisualsKeywords.html', 'html')
  ]
}))
