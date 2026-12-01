import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getAntigravityStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'antigravity',
    title: translate('auto.components.settings.appearance.search.ba1f9d39a6', 'Antigravity usage'),
    description: translate(
      'auto.components.settings.appearance.search.antigravityUsageDescription',
      'Show Antigravity usage in the status bar (opt-in, use at your own risk).'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.antigravityKeyword',
        'antigravity'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.de586def95',
        'subscription'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.51b0ccd6a2', 'google')
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.antigravityToggleDescription',
      "Off by default per the Antigravity team's guidance. Enabling shows the Antigravity usage meter at your own risk."
    )
  }
}
