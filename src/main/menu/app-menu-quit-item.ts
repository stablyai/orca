import { BrowserWindow } from 'electron'
import {
  isRendererShortcutRecorderFocused,
  isRendererTerminalInputFocused
} from '../window/renderer-focus-mirror'
import { appMenuShortcutHint, menuAccelerators } from './app-menu-shortcut-hint'
import { translateMain } from '../i18n/main-i18n'

// The label is localized, so E2E finds the item by id.
const QUIT_AND_STOP_ALL_SESSIONS_MENU_ITEM_ID = 'quit-and-stop-all-sessions'

export type AppMenuQuitHandlers = {
  onQuit: () => void
  isTerminalFirst?: () => boolean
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
  getBindings: () => readonly string[],
  macAppName?: string
): Electron.MenuItemConstructorOptions[] {
  const label =
    macAppName === undefined
      ? translateMain('menu.exit', 'Exit')
      : translateMain('menu.quitApp', `Quit ${macAppName}`, { appName: macAppName })
  const bindings = getBindings()
  const [primary, ...alternates] =
    process.platform === 'darwin' ? menuAccelerators(bindings, process.platform) : []
  const click: NonNullable<Electron.MenuItemConstructorOptions['click']> = (
    item,
    window,
    event
  ) => {
    if (event?.triggeredByAccelerator) {
      // A failed menu rebuild must never leave a cleared Quit shortcut live.
      if (
        !item.accelerator ||
        !menuAccelerators(getBindings(), process.platform).includes(item.accelerator)
      ) {
        return
      }
      if (window instanceof BrowserWindow) {
        const contents = window.webContents
        if (
          isRendererShortcutRecorderFocused(contents) ||
          (!event.metaKey &&
            isRendererTerminalInputFocused(contents) &&
            handlers.isTerminalFirst?.())
        ) {
          return
        }
      }
    }
    handlers.onQuit()
  }
  // macOS needs every key equivalent when no app window can route the shortcut.
  const quitItems: Electron.MenuItemConstructorOptions[] = [
    ...alternates.map((accelerator) => ({ label, accelerator, visible: false, click })),
    {
      ...(primary
        ? { label, accelerator: primary }
        : appMenuShortcutHint(label, bindings, process.platform)),
      click
    }
  ]
  const { onQuitAndStopAllSessions } = handlers
  if (!onQuitAndStopAllSessions) {
    return quitItems
  }
  return [
    {
      id: QUIT_AND_STOP_ALL_SESSIONS_MENU_ITEM_ID,
      ...quitAndStopAllSessionsMenuText(),
      // No accelerator: macOS reserves ⌥⌘Q for "Quit and Keep Windows", the opposite intent.
      click: () => onQuitAndStopAllSessions()
    },
    ...quitItems
  ]
}
