import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getCodeBuddyStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'codebuddy',
    title: translate(
      'auto.components.settings.appearance.search.codebuddyTitle',
      'CodeBuddy usage'
    ),
    description: translate(
      'auto.components.settings.appearance.search.codebuddyDescription',
      'Show your CodeBuddy credit balance in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.codebuddy',
        'codebuddy'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.balance', 'balance'),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.codebuddyTitle',
        'CodeBuddy usage'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.codebuddyToggleDescription',
      'Show CodeBuddy credit balance.'
    )
  }
}
