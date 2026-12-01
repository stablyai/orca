import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserAnnotateButtonSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('settings.browser.annotateButton.title', 'Annotate button click'),
    description: translate(
      'settings.browser.annotateButton.description',
      'Which tool starts when you click the Annotate button in the address bar. Right-click it for the others.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.browser.search.2d2d995c58', 'browser'),
      ...translateSearchKeyword(
        'settings.browser.annotateButton.searchKeywords.annotate',
        'annotate'
      ),
      ...translateSearchKeyword('settings.browser.annotateButton.searchKeywords.grab', 'grab'),
      ...translateSearchKeyword(
        'settings.browser.annotateButton.searchKeywords.comment',
        'comment'
      ),
      ...translateSearchKeyword('settings.browser.annotateButton.searchKeywords.default', 'default')
    ]
  })
)
