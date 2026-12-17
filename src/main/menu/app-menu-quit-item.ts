import { BrowserWindow } from 'electron'
import { isRendererShortcutRecorderFocused } from '../window/renderer-focus-mirror'
import { appMenuShortcutHint } from './app-menu-shortcut-hint'
import { translateMain } from '../i18n/main-i18n'

// The label is localized, so E2E finds the item by id.
const QUIT_AND_STOP_ALL_SESSIONS_MENU_ITEM_ID = 'quit-and-stop-all-sessions'

export type AppMenuQuitHandlers = {
  onQuit: () => void
  /** Confirm, then quit with every terminal session stopped; omitted where the item must not show (serve mode). */
  onQuitAndStopAllSessions?: () => void
}

/** Shared by the app menu and tray; toolTip is macOS-only, the confirmation explains it elsewhere. */
export function quitAndStopAllSessionsMenuText(): Pick<
  Electron.MenuItemConstructorOptions,
  'label' | 'toolTip'
> {
  return {
    label: translateMain('menu.quitAndStopAllSessions', 'Quit Completely...'),
    toolTip: translateMain(
      'menu.quitAndStopAllSessionsTooltip',
      'Also stops every terminal session, including running agents. Plain Quit keeps them running so Orca reattaches on next launch.'
    )
  }
}

/** Quit Completely (when offered) directly above Quit, so Quit stays the last entry. */
export function createAppMenuQuitItems(
  handlers: AppMenuQuitHandlers,
  bindings: readonly string[],
  macAppName?: string
): Electron.MenuItemConstructorOptions[] {
  const label =
    macAppName === undefined
      ? translateMain('menu.exit', 'Exit')
      : translateMain('menu.quitApp', `Quit ${macAppName}`, { appName: macAppName })
  // macOS still needs a key equivalent when every window is minimized or a native panel has focus.
  const quitItem: Electron.MenuItemConstructorOptions = {
    ...appMenuShortcutHint(label, bindings, process.platform, process.platform === 'darwin'),
    click: (_item, window, event) => {
      if (
        event?.triggeredByAccelerator &&
        window instanceof BrowserWindow &&
        isRendererShortcutRecorderFocused(window.webContents)
      ) {
        return
      }
      handlers.onQuit()
    }
  }
  const { onQuitAndStopAllSessions } = handlers
  if (!onQuitAndStopAllSessions) {
    return [quitItem]
  }
  return [
    {
      id: QUIT_AND_STOP_ALL_SESSIONS_MENU_ITEM_ID,
      ...quitAndStopAllSessionsMenuText(),
      // No accelerator: macOS reserves ⌥⌘Q for "Quit and Keep Windows", the opposite intent.
      click: () => onQuitAndStopAllSessions()
    },
    quitItem
  ]
}
