import {
  BROWSER_EXTENSION_SIDE_PANELS_CHANGED_CHANNEL,
  type BrowserExtensionSidePanel
} from '../../../../shared/browser/extensions/browser-extension-side-panel-types'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { fullAppWindows } from '../../../window/app-window-registry'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  resolveOwnerWindowForBrowserPage,
  resolveOwnerWindowKeyForBrowserPage
} from '../tabs-and-windows/browser-extension-page-owner'
import { getBrowserExtensionMainWindow } from '../tabs-and-windows/browser-extension-window-model'

export type SidePanelRoutingTarget = {
  workspaceId: string
  tabId: number | null
  besidePageId: string | null
}

export function resolveSidePanelPageId(panel: SidePanelRoutingTarget): string | null {
  if (panel.tabId !== null) {
    const tabPageId = browserManager.getTabIdForWebContentsId(panel.tabId)
    if (tabPageId) {
      return tabPageId
    }
  }
  if (panel.besidePageId) {
    return panel.besidePageId
  }
  const tabPages = browserManager.getPageIdsOfTab(panel.workspaceId)
  return tabPages[0] ?? panel.workspaceId
}

export function resolveSidePanelOwnerWindowKey(panel: SidePanelRoutingTarget): string {
  const pageId = resolveSidePanelPageId(panel)
  return pageId ? resolveOwnerWindowKeyForBrowserPage(pageId) : MAIN_WINDOW_KEY
}

export function resolveSidePanelWindowId(panel: SidePanelRoutingTarget): number {
  const pageId = resolveSidePanelPageId(panel)
  const ownerWin = pageId
    ? resolveOwnerWindowForBrowserPage(pageId)
    : getBrowserExtensionMainWindow()
  return ownerWin?.id ?? -1
}

/** Publish each live full window only the side panels owned by that window. */
export function broadcastSidePanelsByWindowOwner<T extends SidePanelRoutingTarget>(
  panels: Iterable<T>,
  describe: (panel: T) => BrowserExtensionSidePanel
): void {
  const liveFullWindows = fullAppWindows()
  if (liveFullWindows.length === 0) {
    const mainWindow = getBrowserExtensionMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(
        BROWSER_EXTENSION_SIDE_PANELS_CHANGED_CHANNEL,
        [...panels].map(describe)
      )
    }
    return
  }
  const panelsByWindowKey = new Map<string, BrowserExtensionSidePanel[]>()
  for (const panel of panels) {
    const ownerKey = resolveSidePanelOwnerWindowKey(panel)
    const list = panelsByWindowKey.get(ownerKey) ?? []
    list.push(describe(panel))
    panelsByWindowKey.set(ownerKey, list)
  }
  for (const entry of liveFullWindows) {
    if (entry.window.isDestroyed() || entry.window.webContents.isDestroyed()) {
      continue
    }
    entry.window.webContents.send(
      BROWSER_EXTENSION_SIDE_PANELS_CHANGED_CHANNEL,
      panelsByWindowKey.get(entry.windowKey) ?? []
    )
  }
}
