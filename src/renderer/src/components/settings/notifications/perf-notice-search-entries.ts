import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function createPerfNoticeSearchEntries(): SettingsSearchEntry[] {
  return [
    {
      title: translate('settings.notifications.perfNotices.disk.label', 'Disk almost full'),
      description: translate(
        'settings.notifications.perfNotices.disk.description',
        'Suggest cleaning up workspaces when your disk is almost full.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.notifications.perfNotices.search.disk', 'disk'),
        ...translateSearchKeyword('settings.notifications.perfNotices.search.warning', 'warning')
      ]
    },
    {
      title: translate('settings.notifications.perfNotices.memory.label', 'Memory pressure'),
      description: translate(
        'settings.notifications.perfNotices.memory.description',
        'Warn when this machine is low on available memory or swap.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.notifications.perfNotices.search.memory', 'memory'),
        ...translateSearchKeyword('settings.notifications.perfNotices.search.pressure', 'pressure'),
        ...translateSearchKeyword('settings.notifications.perfNotices.search.swap', 'swap')
      ]
    },
    {
      title: translate(
        'settings.notifications.perfNotices.hiddenTabs.label',
        'Hidden browser tabs'
      ),
      description: translate(
        'settings.notifications.perfNotices.hiddenTabs.description',
        'Suggest Memory Saver when many hidden browser tabs stay loaded.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.notifications.perfNotices.search.tabs', 'tabs'),
        ...translateSearchKeyword('settings.notifications.perfNotices.search.memory', 'memory')
      ]
    },
    {
      title: translate(
        'settings.notifications.perfNotices.orcaChatHistory.label',
        'Large chat history'
      ),
      description: translate(
        'settings.notifications.perfNotices.orcaChatHistory.description',
        'Suggest deleting chats with their workspace when history takes up too much space.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.notifications.perfNotices.search.chat', 'chat'),
        ...translateSearchKeyword('settings.notifications.perfNotices.search.history', 'history'),
        ...translateSearchKeyword('settings.notifications.perfNotices.search.disk', 'disk')
      ]
    }
  ]
}
