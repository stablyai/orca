import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { Translate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { supportsUnreadIconBadge } from '@/app-shell/platform/unread-icon-badge-support'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createHiddenWorkspacesSearchEntry } from './hidden-workspaces-search'

export function supportsWindowsAgentPopups(): boolean {
  return getRendererAppPlatform() === 'win32' && !isWebClientLocation()
}

export function getAgentStyleLabel(t: Translate): string {
  return t('settings.notifications.agentStyle.label', 'Agent notification style')
}

const getLocalNotificationsCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  ...(supportsWindowsAgentPopups()
    ? [
        {
          title: getAgentStyleLabel(translate),
          description: translate(
            'settings.notifications.agentStyle.description',
            'Orca popups show message previews over other apps, even when Windows banners are off. They skip Notification Center and the system sound.'
          ),
          keywords: [
            translate('settings.notifications.agentStyle.system', 'Windows Notification Center'),
            translate('settings.notifications.agentStyle.popup', 'Orca popups'),
            translate('settings.notifications.agentStyle.display', 'Popup display'),
            translate('settings.notifications.agentStyle.primary', 'Primary display'),
            translate('settings.notifications.agentStyle.position', 'Popup position')
          ]
        }
      ]
    : []),
  {
    title: translate('auto.components.settings.notifications.search.machines', 'Machines'),
    description: translate(
      'auto.components.settings.notifications.search.machinesDescription',
      'Choose which SSH hosts and paired servers can notify you here.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword('auto.components.settings.notifications.search.host', 'host'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.remote', 'remote'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.ssh', 'ssh'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.mute', 'mute')
    ]
  },
  createHiddenWorkspacesSearchEntry(),
  {
    title: translate(
      'auto.components.settings.notifications.search.8eeee85a4f',
      'Mute while focused'
    ),
    description: translate(
      'auto.components.settings.notifications.search.7247b97a31',
      'Avoid notifying when Orca is focused on the active worktree.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.a4c3b29a3c',
        'focused'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.fa60d8e4ab',
        'suppress'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.4ada6bfde9',
        'filtering'
      )
    ]
  },
  {
    title: translate(
      'auto.components.settings.notifications.search.8517a2dd51',
      'Notification sound'
    ),
    description: translate(
      'auto.components.settings.notifications.search.c718793e95',
      'Use a built-in sound, system sound or local audio file.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.dc7d7c07cd',
        'sound'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.6e08f78315',
        'audio'
      ),
      ...translateSearchKeyword('auto.components.settings.notifications.search.5362074f19', 'mp3'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.57e34a31cd', 'wav'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.d16ae23645', 'ogg'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.6ecb8418cb', 'm4a'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.722face52f', 'aac'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.079c29aeb5', 'flac'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.3014ad1b8f', 'ding'),
      ...translateSearchKeyword('auto.components.settings.notifications.search.ef86a782cc', 'bong')
    ]
  },
  {
    title: translate(
      'auto.components.settings.notifications.search.fe11c91724',
      'Notification volume'
    ),
    description: translate(
      'auto.components.settings.notifications.search.eeb6f77322',
      'Playback volume for non-system notification sounds.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.dc7d7c07cd',
        'sound'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.d58b64dddf',
        'volume'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ecdeff4993',
        'loudness'
      )
    ]
  },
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
    title: translate('settings.notifications.perfNotices.hiddenTabs.label', 'Hidden browser tabs'),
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
  },
  {
    title: translate(
      'auto.components.settings.notifications.search.55ecae5b7e',
      'Send test notification'
    ),
    description: supportsWindowsAgentPopups()
      ? translate(
          'settings.notifications.agentStyle.test',
          'Preview the selected notification style.'
        )
      : translate(
          'auto.components.settings.notifications.search.4e30b1925e',
          'Trigger a sample desktop notification using the native delivery path.'
        ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword('auto.components.settings.notifications.search.aa288005c3', 'test')
    ]
  }
])

export function getUnreadBadgeLabel(t: Translate): string {
  return getRendererAppPlatform() === 'linux'
    ? t('settings.notifications.dockUnreadBadge.taskbarLabel', 'Unread count on taskbar icon')
    : t('settings.notifications.dockUnreadBadge.label', 'Unread count on Dock icon')
}

const getDockBadgeCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: getUnreadBadgeLabel(translate),
    description: translate(
      'settings.notifications.dockUnreadBadge.description',
      'Count workspaces with unread activity. Off by default.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.notifications.dockUnreadBadge.search.dock', 'dock'),
      ...(getRendererAppPlatform() === 'linux'
        ? translateSearchKeyword('settings.notifications.dockUnreadBadge.search.taskbar', 'taskbar')
        : []),
      ...translateSearchKeyword('settings.notifications.dockUnreadBadge.search.badge', 'badge'),
      ...translateSearchKeyword('settings.notifications.dockUnreadBadge.search.unread', 'unread')
    ]
  }
])

export function getLocalNotificationsPaneSearchEntries(): SettingsSearchEntry[] {
  return supportsUnreadIconBadge()
    ? [...getLocalNotificationsCatalog(), ...getDockBadgeCatalog()]
    : getLocalNotificationsCatalog()
}
