import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getOpenRouterStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'openrouter',
    title: translate(
      'auto.components.settings.appearance.search.openrouterTitle',
      'OpenRouter balance'
    ),
    description: translate(
      'auto.components.settings.appearance.search.openrouterDescription',
      'Show your OpenRouter credit balance in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.openrouter',
        'openrouter'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.balance', 'balance'),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.openrouterTitle',
        'OpenRouter balance'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.openrouterToggleDescription',
      'Show OpenRouter credit balance.'
    )
  }
}
