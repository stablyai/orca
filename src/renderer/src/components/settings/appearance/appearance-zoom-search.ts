import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getZoomEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.37e6b58b0e', 'UI zoom'),
    description: translate(
      'auto.components.settings.appearance.search.adddb91a3d',
      'Scale the entire application interface.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.3ae5de6101', 'zoom'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.0952091186', 'scale'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.0c83659f48', 'shortcut')
    ]
  },
  {
    title: translate('settings.appearance.sidebarZoom.title', 'Sidebar zoom'),
    description: translate(
      'settings.appearance.sidebarZoom.description',
      'Scale the workspace sidebar separately. It follows UI zoom until you change it.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.3ae5de6101', 'zoom'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.0952091186', 'scale'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar')
    ]
  }
])
