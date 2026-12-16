import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getKeepAwakeStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'keep-awake',
    title: translate('settings.appearance.statusBar.keepAwakeTitle', 'Keep awake'),
    description: translate(
      'settings.appearance.statusBar.keepAwakeDescription',
      'Show the keep computer awake control in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword('settings.appearance.statusBar.keepAwakeKeywordAwake', 'awake'),
      ...translateSearchKeyword('settings.appearance.statusBar.keepAwakeKeywordSleep', 'sleep'),
      ...translateSearchKeyword(
        'settings.appearance.statusBar.keepAwakeKeywordCaffeinate',
        'caffeinate'
      )
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.keepAwakeToggleDescription',
      'Show whether Orca is keeping your computer awake. Click it to change the mode.'
    )
  }
}
