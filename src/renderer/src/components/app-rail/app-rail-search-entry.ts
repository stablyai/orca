import type { SettingsSearchEntry } from '../settings/search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../settings/search/settings-search-keywords'

export const getAppRailSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.experimental.search.appRail.title', 'App rail'),
  description: translate(
    'auto.components.settings.experimental.search.appRail.description',
    'Icon bar on the left edge for switching between workspaces and other pages.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
    ['auto.components.settings.experimental.search.appRail.rail', 'rail'],
    ['auto.components.settings.experimental.search.appRail.navigation', 'navigation'],
    ['auto.components.settings.experimental.search.appRail.sidebar', 'sidebar'],
    ['auto.components.settings.experimental.search.appRail.icons', 'icons']
  ])
}))
