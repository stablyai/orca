import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getHostUsageStatusBarToggleSearchEntry(): {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
} {
  return {
    id: 'host-usage',
    title: translate('settings.appearance.statusBar.hostUsageTitle', 'Host usage'),
    description: translate(
      'settings.appearance.statusBar.hostUsageDescription',
      'Show CPU, memory and free disk of the host the active workspace runs on.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.896eb53fd4',
        'status bar'
      ),
      ...translateSearchKeyword('settings.appearance.statusBar.hostUsageKeywordCpu', 'cpu'),
      ...translateSearchKeyword('settings.appearance.statusBar.hostUsageKeywordRam', 'ram'),
      ...translateSearchKeyword('settings.appearance.statusBar.hostUsageKeywordDisk', 'disk')
    ],
    toggleDescription: translate(
      'settings.appearance.statusBar.hostUsageToggleDescription',
      'Show CPU load, memory and free disk of the active host. Click it for details.'
    )
  }
}
