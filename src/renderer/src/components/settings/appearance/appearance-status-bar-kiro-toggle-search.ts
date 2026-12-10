import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getKiroStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'kiro',
    title: translate('auto.components.settings.appearance.search.kiro.title', 'Kiro usage'),
    description: translate(
      'auto.components.settings.appearance.search.kiro.description',
      'Show monthly Kiro credit usage in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.kiro.kw.kiro', 'kiro'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.kiro.kw.credits',
        'credits'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.kiro.title',
        'Kiro usage'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.kiroToggleDescription',
      'Show monthly credit usage for your Kiro account.'
    )
  }
}
