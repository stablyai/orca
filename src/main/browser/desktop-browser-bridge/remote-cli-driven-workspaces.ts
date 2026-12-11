// SSH-driven workspaces lose programmatic clipboard reads until quit; user paste still works.
import { webContents } from 'electron'
import { parseChromeExtensionUrl } from '../../../shared/browser/extensions/browser-extension-url'
import { getLoadedBrowserManager } from '../guest-lifecycle/manager/browser-manager-slot'

const drivenWorkspaceIds = new Set<string>()

export function markRemoteCliDrivenWorkspace(workspaceId: string): void {
  drivenWorkspaceIds.add(workspaceId)
}

export function isRemoteCliDrivenGuest(webContentsId: number | undefined): boolean {
  if (drivenWorkspaceIds.size === 0) {
    return false
  }
  // Include popups because they can run code from a host-driven opener.
  const manager = getLoadedBrowserManager()
  const pageId =
    webContentsId === undefined
      ? null
      : (manager?.getOwningTabIdForGuestWebContentsId(webContentsId) ?? null)
  // Unknown guests may belong to a host-driven workspace; deny all but extension pages.
  if (!pageId) {
    return !isUnownedExtensionPage(webContentsId)
  }
  const workspaceId = manager?.getWorktreeIdForTab(pageId)
  return workspaceId !== undefined && drivenWorkspaceIds.has(workspaceId)
}

function isUnownedExtensionPage(webContentsId: number | undefined): boolean {
  const contents = webContentsId === undefined ? undefined : webContents.fromId(webContentsId)
  return Boolean(contents && !contents.isDestroyed() && parseChromeExtensionUrl(contents.getURL()))
}
