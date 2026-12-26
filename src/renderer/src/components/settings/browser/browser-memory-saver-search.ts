import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserMemorySaverSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.browser.memorySaver.title', 'Memory Saver'),
  description: translate(
    'settings.browser.memorySaver.description',
    'Unload inactive tabs to free memory. Tabs reload when reopened.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
    ['settings.browser.memorySaver.searchKeywords.memory', 'memory'],
    ['settings.browser.memorySaver.searchKeywords.tabs', 'tabs'],
    ['settings.browser.memorySaver.searchKeywords.idle', 'idle'],
    ['settings.browser.memorySaver.searchKeywords.sleep', 'sleep'],
    ['settings.browser.memorySaver.searchKeywords.performance', 'performance']
  ])
}))
