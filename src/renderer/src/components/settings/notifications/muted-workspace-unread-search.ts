import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getMutedWorkspaceUnreadEntry = createLocalizedCatalog(() => ({
  title: translate(
    'settings.notifications.mutedWorkspacesShowUnread.label',
    'Muted workspaces still show unread'
  ),
  description: translate(
    'settings.notifications.mutedWorkspacesShowUnread.description',
    'Turn off to keep workspaces muted with Mute Notifications from turning unread when their agent finishes or rings the bell.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'settings.notifications.mutedWorkspacesShowUnread.search.mute',
      'mute'
    ),
    ...translateSearchKeyword(
      'settings.notifications.mutedWorkspacesShowUnread.search.unread',
      'unread'
    ),
    ...translateSearchKeyword('settings.notifications.mutedWorkspacesShowUnread.search.dot', 'dot')
  ]
}))
