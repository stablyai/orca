import type { Tray } from 'electron'
import type { TrayMenuItem } from './mac-menu-bar-tray'
import { attachWindowsTrayAgentPanelClicks } from './tray-agent-panel-clicks'
import { destroyTrayAgentPanel, trayAgentPanelEnabled } from './tray-agent-panel-window'
import { safeMenuAction } from './system-tray-menu'

// A click the router is still holding would otherwise open the panel after its listeners are gone.
let cancelHeldClick: (() => void) | null = null

export function cancelWindowsTrayPanelClick(): void {
  cancelHeldClick?.()
  cancelHeldClick = null
}

/** Windows and Linux: a click brings Orca back, unless the Windows agents panel is on and takes it.
 *  A change of that setting rewires the live icon. */
export function wireClickToOpenTray(
  nativeTray: Tray,
  buildMenu: () => TrayMenuItem[] | null,
  openWindow: () => void
): void {
  cancelWindowsTrayPanelClick()
  for (const event of ['click', 'double-click', 'right-click'] as const) {
    nativeTray.removeAllListeners(event)
  }
  if (trayAgentPanelEnabled()) {
    // A menu attached while the panel was off would open before right click closes the panel.
    nativeTray.setContextMenu(null)
    cancelHeldClick = attachWindowsTrayAgentPanelClicks(nativeTray, buildMenu, openWindow)
    return
  }
  // Right click opens the attached menu; on Linux, activation depends on the desktop environment.
  nativeTray.on(
    'click',
    safeMenuAction(() => openWindow())
  )
}

/** Windows: applies the agents-panel setting to the live icon, rewired in place rather than recreated. */
export function rewireWindowsTrayAgentPanel(
  nativeTray: Tray,
  buildMenu: () => TrayMenuItem[] | null,
  openWindow: () => void
): void {
  if (!trayAgentPanelEnabled()) {
    destroyTrayAgentPanel()
  }
  wireClickToOpenTray(nativeTray, buildMenu, openWindow)
}
