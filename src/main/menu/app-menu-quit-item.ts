import { BrowserWindow, Menu } from 'electron'
import { formatKeybindingList } from '../../shared/keybindings/formatting'
import { toMenuAccelerator } from './app-menu-shortcut-hint'
import { isRendererShortcutRecorderFocused } from '../window/renderer-focus-mirror'
import { translateMain } from '../i18n/main-i18n'

// The label is localized, so E2E finds the item by id.
const QUIT_AND_STOP_ALL_SESSIONS_MENU_ITEM_ID = 'quit-and-stop-all-sessions'

export type AppMenuQuitHandlers = {
  onQuit: () => void
  /** Confirm, then quit with every terminal session stopped; omitted where the item must not show (serve mode). */
  onQuitAndStopAllSessions?: () => void
}

// Use the same guarded command for native menu clicks and shortcuts routed by Orca.
const QUIT_MENU_ITEM_ID = 'app-quit'

export function invokeAppMenuQuit(): void {
  Menu.getApplicationMenu()?.getMenuItemById(QUIT_MENU_ITEM_ID)?.click()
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
  const accelerators = bindings
    .map((binding) => toMenuAccelerator(binding, process.platform))
    .filter((value) => value !== null)
  const click: NonNullable<Electron.MenuItemConstructorOptions['click']> = (
    _item,
    window,
    event
  ) => {
    if (
      event?.triggeredByAccelerator &&
      window instanceof BrowserWindow &&
      isRendererShortcutRecorderFocused(window.webContents)
    ) {
      return
    }
    handlers.onQuit()
  }
  const quitItem: Electron.MenuItemConstructorOptions = {
    id: QUIT_MENU_ITEM_ID,
    label:
      !accelerators.length && bindings.length
        ? `${label} (${formatKeybindingList(bindings, process.platform)})`
        : label,
    accelerator: accelerators[0],
    click
  }
  // Keep alternate chords active in native panels, including when no renderer has focus.
  const quitItems = [
    ...accelerators.slice(1).map((accelerator) => ({ label, accelerator, visible: false, click })),
    quitItem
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
