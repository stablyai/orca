import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getCopilotStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'copilot',
    title: translate(
      'auto.components.settings.appearance.search.copilot.title',
      'GitHub Copilot usage'
    ),
    description: translate(
      'auto.components.settings.appearance.search.copilot.description',
      'Show GitHub Copilot CLI AI credits in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.copilot.kw.copilot',
        'copilot'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.copilot.kw.github',
        'github'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.copilot.kw.aic',
        'ai credits'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.copilot.title',
        'GitHub Copilot usage'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.copilotToggleDescription',
      'Show remaining AI credits for your GitHub Copilot CLI account.'
    )
  }
}
