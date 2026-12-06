import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getQwenTokenPlanStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'qwen-token-plan',
    title: translate(
      'auto.components.settings.appearance.search.qwenTokenPlanTitle',
      'QwenCloud Token Plan'
    ),
    description: translate(
      'auto.components.settings.appearance.search.qwenTokenPlanDescription',
      'Show your QwenCloud Token Plan monthly credits in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.qwen', 'qwen'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.qwenTokenPlanTitle',
        'QwenCloud Token Plan'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.qwenTokenPlanToggleDescription',
      'Show QwenCloud Token Plan monthly credits.'
    )
  }
}
