import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

export function createHiddenWorkspacesSearchEntry(): SettingsSearchEntry {
  return {
    title: translate(
      'auto.components.settings.NotificationsPane.3b77513cd0',
      'Notify about hidden workspaces'
    ),
    description: translate(
      'auto.components.settings.NotificationsPane.e4b5e909ff',
      'Turn off to mute desktop and phone alerts and hide unread dots for workspaces hidden by the sidebar’s Hide switches.'
    ),
    keywords: searchKeywords([
      [
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications',
        { aliases: ['notify'] }
      ],
      ['auto.components.settings.notifications.search.mute', 'mute'],
      ['sidebar.hiddenProjects.keywordHidden', 'hidden'],
      ['sidebar.hiddenProjects.keywordHide', 'hide'],
      ['sidebar.hiddenProjects.keywordSidebar', 'sidebar'],
      ['settings.notifications.dockUnreadBadge.search.unread', 'unread'],
      [
        'auto.components.settings.general.search.7baf524b04',
        'workspace',
        { aliases: ['workspaces'] }
      ]
    ])
  }
}
