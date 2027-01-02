import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserExtensionsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.browser.extensions.title', 'Extensions'),
  description: translate(
    'settings.browser.extensions.description',
    'Chrome extensions for the selected local browser profile.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
    ['settings.browser.extensions.keywordExtension', 'extension'],
    ['settings.browser.extensions.keywordChrome', 'chrome'],
    ['settings.browser.extensions.keywordUnpacked', 'unpacked'],
    ['settings.browser.extensions.keywordDeveloperMode', 'developer mode'],
    ['settings.browser.extensions.keywordPassword', 'password manager']
  ]),
  targetSectionId: 'browser-extensions'
}))
