import type { BrowserWindow } from 'electron'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
import { mainProcessState as state } from '../../../startup/main-process-state'
import { workspaceIdentityFor } from '../../../runtime/window-ownership/workspace-identity-resolution'
import { appWindowByKey } from '../../../window/app-window-registry'
import { ownerOf } from '../../../window/app-window-routing'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { getBrowserExtensionMainWindow } from './browser-extension-window-model'

/** Resolve a browser page (or outer browser tab) to its Orca workspace identity via browserManager or main's layout. */
export function resolveWorkspaceForBrowserPage(browserPageId: string): WorkspaceIdentity | null {
  const runtime = state.core.runtime
  const worktreeId = browserManager.getWorktreeIdForTab(browserPageId)
  if (worktreeId) {
    return runtime ? runtime.resolveWorkspaceIdentity(worktreeId) : workspaceIdentityFor(worktreeId)
  }
  return runtime?.findWorkspaceForBrowserPage(browserPageId) ?? null
}

/** Resolve the window key that owns a browser page; defaults to main when unmapped. */
export function resolveOwnerWindowKeyForBrowserPage(browserPageId: string): string {
  const ws = resolveWorkspaceForBrowserPage(browserPageId)
  return ws ? ownerOf(ws) : MAIN_WINDOW_KEY
}

/** Resolve the live BrowserWindow holding a browser page, with main-window fallback for unregistered test windows. */
export function resolveOwnerWindowForBrowserPage(browserPageId: string): BrowserWindow | null {
  const ownerKey = resolveOwnerWindowKeyForBrowserPage(browserPageId)
  const registered = appWindowByKey(ownerKey)?.window ?? null
  if (registered) {
    return registered
  }
  return ownerKey === MAIN_WINDOW_KEY ? getBrowserExtensionMainWindow() : null
}
