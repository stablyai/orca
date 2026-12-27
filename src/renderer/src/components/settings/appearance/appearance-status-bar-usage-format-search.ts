import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

/** Settings-search entry for the status bar usage format template. */
export const getStatusBarUsageFormatEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.appearance.search.statusBarUsageFormat.title',
    'Usage format'
  ),
  description: translate(
    'auto.components.settings.appearance.search.statusBarUsageFormat.description',
    'Use placeholders to format each provider’s usage in the status bar.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
    ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
    ['auto.components.settings.appearance.search.statusBarUsageFormat.format', 'format'],
    ['auto.components.settings.appearance.search.statusBarUsageFormat.template', 'template'],
    ['auto.components.settings.appearance.search.statusBarUsageFormat.placeholder', 'placeholder']
  ])
}))
