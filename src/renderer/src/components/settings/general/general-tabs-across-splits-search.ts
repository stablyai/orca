import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGeneralTabsAcrossSplitsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'settings.general.tabsAcrossSplits.title',
      'Tab switching continues into the next split'
    ),
    description: translate(
      'settings.general.tabsAcrossSplits.description',
      'Next and previous tab move on into the neighbouring split pane, and Focus next / previous pane step between panes too.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.general.search.2a254b725e', 'tab'),
      ...translateSearchKeyword('auto.components.settings.general.search.be24c7cd67', 'split'),
      ...translateSearchKeyword('auto.components.settings.general.search.pane', 'pane'),
      ...translateSearchKeyword('auto.components.settings.general.search.fb84767421', 'switch'),
      ...translateSearchKeyword('auto.components.settings.general.search.next', 'next'),
      ...translateSearchKeyword('auto.components.settings.general.search.previous', 'previous'),
      ...translateSearchKeyword('auto.components.settings.general.search.cycle', 'cycle')
    ]
  })
)
