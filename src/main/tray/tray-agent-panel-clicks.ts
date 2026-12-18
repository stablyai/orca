import { Menu, screen, type Tray } from 'electron'
import { deferAppKitSceneMutation } from '../window/desktop-integration/appkit-scene-mutation'
import type { MenuBarIconBounds } from './mac-menu-bar-protocol'
import type { TrayMenuItem } from './mac-menu-bar-tray'
import {
  closeTrayAgentPanel,
  configureTrayAgentPanel,
  openTrayAgentPanel,
  toggleTrayAgentPanel,
  trayAgentPanelClickCloses,
  trayAgentPanelEnabled
} from './tray-agent-panel-window'
import { resolveWindowsTrayAnchor } from './tray-agent-panel-position'
import { createWindowsTrayClickRouter } from './windows-tray-click-router'
import type { TrayAgentPanelMenuItem } from '../../shared/tray-agent-panel/tray-agent-panel-ipc'
import { safeMenuAction } from './system-tray-menu'

/** The panel footer is the classic menu: same labels, same actions, same platform/serve filtering. */
export function configureTrayAgentPanelMenu(
  buildMenu: () => TrayMenuItem[] | null,
  showMainWindow: () => void
): void {
  configureTrayAgentPanel({
    readMenu: () =>
      (buildMenu() ?? []).flatMap((item): TrayAgentPanelMenuItem[] => {
        if (item.type === 'separator') {
          return [{ type: 'separator' }]
        }
        // The dev label row has no action; the panel has its own title.
        return item.id && item.label ? [{ type: 'item', action: item.id, label: item.label }] : []
      }),
    runMenuAction: (action) =>
      buildMenu()
        ?.find((item) => item.id === action)
        ?.click?.(),
    showMainWindow
  })
}

/** Helper-owned icon: the helper reports left clicks with the icon frame; it pops up the menu itself. */
export function helperTrayAgentPanelCallbacks(enabled: boolean): {
  onClick?: (bounds: MenuBarIconBounds) => void
  onMenuOpen?: () => void
} {
  if (!enabled) {
    return {}
  }
  return {
    onClick: (bounds) => deferAppKitSceneMutation(() => toggleTrayAgentPanel(bounds)),
    // The classic menu replaces the panel rather than opening on top of it.
    onMenuOpen: () => deferAppKitSceneMutation(closeTrayAgentPanel)
  }
}

/** In-process icon: left click toggles the agent panel; right click keeps the classic menu. */
export function attachTrayAgentPanelClicks(
  nativeTray: Tray,
  buildMenu: () => TrayMenuItem[] | null
): void {
  nativeTray.on(
    'click',
    safeMenuAction(() => {
      const bounds = nativeTray.getBounds()
      // Window writes inside the AppKit status-item callout can deadlock main; run them next turn.
      deferAppKitSceneMutation(() => toggleTrayAgentPanel(bounds))
    })
  )
  nativeTray.on(
    'right-click',
    safeMenuAction(() => {
      const menu = buildMenu()
      if (menu) {
        // Same rule as the left click: hide the panel, then pop the menu, outside the AppKit callout.
        deferAppKitSceneMutation(() => {
          closeTrayAgentPanel()
          nativeTray.popUpContextMenu(Menu.buildFromTemplate(menu))
        })
      }
    })
  )
}

/** Windows icon with the panel on: click opens the panel, double click opens Orca, right click the menu.
 *  Returns a cancel for a click still waiting, for whoever removes these listeners. */
export function attachWindowsTrayAgentPanelClicks(
  nativeTray: Tray,
  buildMenu: () => TrayMenuItem[] | null,
  openWindow: () => void
): () => void {
  const router = createWindowsTrayClickRouter({
    clickCloses: trayAgentPanelClickCloses,
    openPanel: (anchor) => {
      // The setting may be turned off, or the icon removed, while the click waits.
      if (!nativeTray.isDestroyed() && trayAgentPanelEnabled()) {
        openTrayAgentPanel(anchor)
      }
    },
    closePanel: closeTrayAgentPanel,
    openWindow
  })
  nativeTray.on(
    'click',
    safeMenuAction(() =>
      router.click(
        resolveWindowsTrayAnchor(
          nativeTray.getBounds(),
          screen.getCursorScreenPoint(),
          screen.getAllDisplays().map((display) => display.bounds)
        )
      )
    )
  )
  nativeTray.on(
    'double-click',
    safeMenuAction(() => router.doubleClick())
  )
  nativeTray.on(
    'right-click',
    safeMenuAction(() => {
      router.cancel()
      closeTrayAgentPanel()
      const menu = buildMenu()
      if (menu) {
        nativeTray.popUpContextMenu(Menu.buildFromTemplate(menu))
      }
    })
  )
  return () => router.cancel()
}
