import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserAnnotateStartToolSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('settings.browser.annotateStartTool.title', 'Annotate button starts with'),
    description: translate(
      'settings.browser.annotateStartTool.description',
      'The tool a click on the toolbar Annotate button turns on.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.browser.search.2d2d995c58', 'browser'),
      ...translateSearchKeyword(
        'settings.browser.annotateStartTool.searchKeywords.annotate',
        'annotate'
      ),
      ...translateSearchKeyword('settings.browser.annotateStartTool.searchKeywords.grab', 'grab'),
      ...translateSearchKeyword('settings.browser.annotateStartTool.searchKeywords.draw', 'draw'),
      ...translateSearchKeyword(
        'settings.browser.annotateStartTool.searchKeywords.toolbar',
        'toolbar'
      ),
      ...translateSearchKeyword('settings.browser.annotateStartTool.searchKeywords.tool', 'tool')
    ]
  })
)

export function matchesBrowserAnnotateStartToolSearch(query: string): boolean {
  return matchesSettingsSearch(query, [getBrowserAnnotateStartToolSearchEntry()])
}
