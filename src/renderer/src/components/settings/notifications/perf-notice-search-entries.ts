import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

export function createPerfNoticeSearchEntries(): SettingsSearchEntry[] {
  return [
    {
      title: translate('settings.notifications.perfNotices.disk.label', 'Disk almost full'),
      description: translate(
        'settings.notifications.perfNotices.disk.description',
        'Suggest cleaning up workspaces when your disk is almost full.'
      ),
      keywords: searchKeywords([
        ['settings.notifications.perfNotices.search.disk', 'disk'],
        ['settings.notifications.perfNotices.search.warning', 'warning']
      ])
    },
    {
      title: translate('settings.notifications.perfNotices.memory.label', 'Memory pressure'),
      description: translate(
        'settings.notifications.perfNotices.memory.description',
        'Warn when this machine is low on available memory or swap.'
      ),
      keywords: searchKeywords([
        ['settings.notifications.perfNotices.search.memory', 'memory'],
        ['settings.notifications.perfNotices.search.pressure', 'pressure'],
        ['settings.notifications.perfNotices.search.swap', 'swap']
      ])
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
      keywords: searchKeywords([
        ['settings.notifications.perfNotices.search.tabs', 'tabs'],
        ['settings.notifications.perfNotices.search.memory', 'memory']
      ])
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
      keywords: searchKeywords([
        ['settings.notifications.perfNotices.search.chat', 'chat'],
        ['settings.notifications.perfNotices.search.history', 'history'],
        ['settings.notifications.perfNotices.search.disk', 'disk']
      ])
    }
  ]
}
