import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

/** Settings-search entry for the switch that shows or hides the whole status bar. */
export const getShowStatusBarEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.appearance.statusBar.showTitle', 'Show status bar'),
  description: translate(
    'settings.appearance.statusBar.showDescription',
    'Show the status bar at the bottom of the window.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.appearance.search.896eb53fd4',
      'status bar'
    ),
    ...translateSearchKeyword('settings.appearance.statusBar.showKeywordHide', 'hide')
  ]
}))
