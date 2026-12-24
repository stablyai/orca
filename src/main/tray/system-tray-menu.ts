import { translateMain } from '../i18n/main-i18n'
import { pendingUpdaterSetupRegistration } from '../updater/lifecycle/updater-setup-registration'
import { quitAndStopAllSessionsMenuText } from '../menu/app-menu-quit-item'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  type MenuBarActivitySnapshot
} from '../../shared/tray/menu-bar-activity-types'
import type { TrayMenuItem } from './mac-menu-bar-tray'
import type { SystemTrayOptions } from './system-tray'
import { buildMenuBarActivityMenuItems } from './system-tray-activity-menu'

// Tray/menu listeners lack IPC promise guards; contain action failures rather than throw fatally into main.
export function safeMenuAction(action: () => void): () => void {
  return () => {
    try {
      action()
    } catch (error) {
      console.error('[system-tray] menu action failed', error)
    }
  }
}

export function buildTrayMenu(
  opts: SystemTrayOptions,
  devLabel: string | null,
  activitySnapshot: MenuBarActivitySnapshot = EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT
): TrayMenuItem[] {
  const activityItems =
    process.platform === 'darwin'
      ? buildMenuBarActivityMenuItems(activitySnapshot, {
          onOpenActivityInbox: opts.onOpenActivityInbox,
          onSelectActivityItem: opts.onSelectActivityItem
        })
      : []
  return [
    ...(devLabel
      ? ([
          // Label dev trays by worktree/branch to distinguish concurrent instances.
          { label: devLabel, enabled: false },
          { type: 'separator' }
        ] satisfies TrayMenuItem[])
      : []),
    ...activityItems,
    {
      id: 'open',
      label: translateMain('tray.openOrca', 'Open Orca'),
      click: safeMenuAction(() => opts.onOpen())
    },
    { type: 'separator' },
    // Share app-menu translation keys so tray labels cannot drift.
    ...(process.platform === 'darwin'
      ? ([
          {
            id: 'settings',
            label: translateMain('menu.settings', 'Settings'),
            click: safeMenuAction(() => opts.onOpenSettings())
          },
          {
            id: 'updates',
            enabled: !pendingUpdaterSetupRegistration(),
            label: translateMain('menu.checkForUpdates', 'Check for Updates...'),
            click: safeMenuAction(() => opts.onCheckForUpdates())
          },
          { type: 'separator' }
        ] satisfies TrayMenuItem[])
      : []),
    ...(opts.onQuitAndStopAllSessions
      ? ([
          {
            id: 'quit-completely',
            ...quitAndStopAllSessionsMenuText(),
            click: safeMenuAction(opts.onQuitAndStopAllSessions)
          }
        ] satisfies TrayMenuItem[])
      : []),
    {
      id: 'quit',
      label: translateMain('tray.quit', 'Quit'),
      click: safeMenuAction(() => opts.onQuit())
    }
  ]
}
