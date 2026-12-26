import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatA2uiSurfacesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-a2ui-surfaces',
  title: translate('components.settings.nativeChat.a2uiSurfacesTitle', 'A2UI surfaces'),
  description: translate(
    'components.settings.nativeChat.a2uiSurfacesCopy',
    'Let agents draw interactive surfaces in new chats.'
  ),
  keywords: searchKeywords([
    ['components.settings.nativeChat.a2uiSurfacesSearchSurfaces', 'surfaces'],
    ['components.settings.nativeChat.a2uiSurfacesSearchGenerative', 'generative']
  ])
}))
