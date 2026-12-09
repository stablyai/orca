import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywordTranslator } from '../../search/settings-search-keywords'

export function getExtraLinkBrowserTitle(t: Translate = translate): string {
  return t('settings.browser.extraLinkBrowser.title', 'Another browser for links')
}

export function getExtraLinkBrowserDescription(t: Translate = translate): string {
  return t(
    'settings.browser.extraLinkBrowser.description',
    'Adds this browser to link actions, below System Browser, without changing your default browser.'
  )
}

export function getExtraLinkBrowserSearchEntry(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: getExtraLinkBrowserTitle(t),
    description: getExtraLinkBrowserDescription(t),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.browser.search.2d2d995c58', 'browser'),
      ...translateSearchKeyword('auto.components.settings.browser.search.bea27bac4b', 'links'),
      ...translateSearchKeyword('settings.browser.extraLinkBrowser.keywordExternal', 'external'),
      ...translateSearchKeyword('settings.browser.extraLinkBrowser.keywordInstalled', 'installed'),
      ...translateSearchKeyword('settings.browser.extraLinkBrowser.keywordOpenWith', 'open with')
    ]
  }
}
