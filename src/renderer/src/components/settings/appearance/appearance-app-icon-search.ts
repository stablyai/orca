import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getAppIconEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.19aa904233', 'App icon'),
    description: translate(
      'auto.components.settings.appearance.search.e80c2af428',
      'Appears in the Dock and window switcher.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.2cfb3420c0', 'app icon'],
      ['auto.components.settings.appearance.search.1f2880a9d5', 'orca'],
      ['auto.components.settings.appearance.search.d18b54ca90', 'dock'],
      ['auto.components.settings.appearance.search.e5bc35d59e', 'window'],
      ['auto.components.settings.appearance.search.651f35b2c6', 'switcher'],
      ['auto.components.settings.appearance.search.f586abfa35', 'blue'],
      ['auto.components.settings.appearance.search.468448bba4', 'watercolor'],
      ['settings.appearance.appIcon.customKeyword', 'custom'],
      ['settings.appearance.appIcon.importKeyword', 'import']
    ])
  }
])
