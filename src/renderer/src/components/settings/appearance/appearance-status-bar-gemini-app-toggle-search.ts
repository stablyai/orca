import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getGeminiAppStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  const description = translate(
    'geminiAppUsage.description',
    'Read current and weekly limits from the default Orca browser profile every 15 minutes.'
  )
  return {
    id: 'gemini-app',
    title: translate('geminiAppUsage.title', 'Gemini App usage'),
    description,
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.2804a920ad', 'gemini'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.51b0ccd6a2', 'google'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.00a028f25f', 'usage')
    ],
    toggleDescription: description
  }
}
