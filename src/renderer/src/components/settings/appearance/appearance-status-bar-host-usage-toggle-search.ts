import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

export function getHostUsageStatusBarToggleSearchEntry(): StatusBarToggleEntry {
  return {
    id: 'host-usage',
    title: translate('settings.appearance.statusBar.hostUsageTitle', 'Host usage'),
    description: translate(
      'settings.appearance.statusBar.hostUsageDescription',
      'Show CPU, memory and free disk of the host the active workspace runs on.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
      ['settings.appearance.statusBar.hostUsageKeywordCpu', 'cpu'],
      ['settings.appearance.statusBar.hostUsageKeywordRam', 'ram'],
      ['settings.appearance.statusBar.hostUsageKeywordDisk', 'disk']
    ]),
    toggleDescription: translate(
      'settings.appearance.statusBar.hostUsageToggleDescription',
      'Show CPU load, memory and free disk of the active host. Click it for details.'
    )
  }
}
