import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getSinglePaneWidthEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate(
      'auto.components.settings.appearance.search.singlePaneWidth',
      'Single Pane Width'
    ),
    description: translate(
      'auto.components.settings.appearance.search.singlePaneWidthSummary',
      'Maximum width for a tab with no splits — terminal, editor or preview — centered in the window.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.kwWidth', 'width'],
      ['auto.components.settings.appearance.search.kwMaxWidth', 'max width'],
      ['auto.components.settings.appearance.search.kwCentered', 'centered'],
      ['auto.components.settings.appearance.search.kwSingle', 'single'],
      ['auto.components.settings.appearance.search.kwWide', 'wide'],
      ['auto.components.settings.appearance.search.kwUnsplit', 'unsplit'],
      ['auto.components.settings.appearance.search.kwPane', 'pane'],
      ['auto.components.settings.appearance.search.kwBrowser', 'browser'],
      ['auto.components.settings.appearance.search.kwEditor', 'editor'],
      // Kept so a user who has always searched "terminal" for this still lands on it.
      ['auto.components.settings.appearance.search.kwTerminal', 'terminal']
    ])
  }
])
