import type { BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import { mainProcessState as state } from '../../../startup/main-process-state'
import { workspaceIdentityFor } from '../../../runtime/window-ownership/workspace-identity-resolution'
import { appWindowByKey } from '../../../window/app-window-registry'
import { hasNonMainWorkspaceOwner } from '../../../window/app-window-routing'
import { ownerOfWorkspaceBrowserPage } from '../../../runtime/window-ownership/window-ownership-reader'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'

/** Resolve a browser page (or outer browser tab) to its Orca workspace identity via browserManager or main's layout. */
export function resolveWorkspaceForBrowserPage(browserPageId: string): WorkspaceIdentity | null {
  const runtime = state.core.runtime
  const worktreeId = browserManager.getWorktreeIdForTab(browserPageId)
  if (worktreeId) {
    return runtime
      ? runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
      : workspaceIdentityFor(worktreeId)
  }
  return runtime?.parts.tabs.findWorkspaceForBrowserPage(browserPageId) ?? null
}

/** Resolve the window key that owns a browser page; defaults to main when unmapped. */
export function resolveOwnerWindowKeyForBrowserPage(browserPageId: string): string {
  // Single-window fast path: avoid scanning layout partitions when no non-main claims exist.
  if (!hasNonMainWorkspaceOwner()) {
    return MAIN_WINDOW_KEY
  }
  const ws = resolveWorkspaceForBrowserPage(browserPageId)
  return ws ? ownerOfWorkspaceBrowserPage(ws, browserPageId) : MAIN_WINDOW_KEY
}

/** Resolve the live BrowserWindow holding a browser page. */
export function resolveOwnerWindowForBrowserPage(browserPageId: string): BrowserWindow | null {
  const ownerKey = resolveOwnerWindowKeyForBrowserPage(browserPageId)
  return appWindowByKey(ownerKey)?.window ?? null
}
