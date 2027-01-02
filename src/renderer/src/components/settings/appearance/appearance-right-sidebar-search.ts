import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getRightSidebarStateEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.appearance.search.rightSidebarStatePerWorkspace.title',
    'Right sidebar per workspace'
  ),
  description: translate(
    'auto.components.settings.appearance.search.rightSidebarStatePerWorkspace.description',
    "Remember each workspace's right sidebar open state, tab, and width."
  ),
  keywords: searchKeywords([
    ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
    ['auto.components.settings.appearance.search.rightSidebarStatePerWorkspace.right', 'right'],
    ['auto.components.settings.appearance.search.rightSidebarStatePerWorkspace.panel', 'panel'],
    [
      'auto.components.settings.appearance.search.rightSidebarStatePerWorkspace.remember',
      'remember'
    ],
    ['auto.components.settings.appearance.search.rightSidebarStatePerWorkspace.layout', 'layout']
  ])
}))
