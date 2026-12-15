import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getDeepSeekStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'deepseek',
    title: translate(
      'auto.components.settings.appearance.search.deepseekTitle',
      'DeepSeek balance'
    ),
    description: translate(
      'auto.components.settings.appearance.search.deepseekDescription',
      'Show your DeepSeek API prepaid balance in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.deepseek', 'deepseek'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.balance', 'balance'),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.deepseekTitle',
        'DeepSeek balance'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.deepseekToggleDescription',
      'Show DeepSeek API prepaid balance.'
    )
  }
}
