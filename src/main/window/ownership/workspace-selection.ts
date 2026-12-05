import { app, type BrowserWindow } from 'electron'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { CreateWorktreeResult } from '../../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../../shared/worktree/creation/launch-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import { appWindowByKey } from '../app-window-registry'
import { ownerOf, ownerOfTab } from '../app-window-routing'

export type SelectWorkspaceMainWindowOpener = {
  canOpen: () => boolean
  open: () => BrowserWindow | Promise<BrowserWindow>
}

export type SelectWorkspaceOptions = {
  focus?: boolean
  /** Optional tab id to reveal inside the window that owns that tab (may be a tab window). */
  tabId?: string
  repoId?: string
  setup?: CreateWorktreeResult['setup']
  startup?: WorktreeStartupLaunch
  defaultTabs?: CreateWorktreeResult['defaultTabs']
  providesInitialSurface?: boolean
  /** Replace the default `ui:activateWorktree` send when the caller carries a richer target (e.g. dashboard reveal). */
  deliver?: (window: BrowserWindow) => void
  /** Optional follow-up sent to the same resolved owner window right after `ui:activateWorktree`. */
  afterSelect?: (window: BrowserWindow) => void
}

let mainWindowOpener: SelectWorkspaceMainWindowOpener | null = null

export function setSelectWorkspaceMainWindowOpener(
  opener: SelectWorkspaceMainWindowOpener | null
): void {
  mainWindowOpener = opener
}

export async function openMainWindowIfAvailable(): Promise<boolean> {
  if (!mainWindowOpener || !mainWindowOpener.canOpen()) {
    return false
  }
  const opened = await mainWindowOpener.open()
  return !opened.isDestroyed() && !opened.webContents.isDestroyed()
}
function waitForMainFrameLoaded(window: BrowserWindow): Promise<boolean> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return Promise.resolve(false)
  }
  if (!window.webContents.isLoadingMainFrame()) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      window.removeListener('closed', onGone)
      window.webContents.removeListener('destroyed', onGone)
      window.webContents.removeListener('did-finish-load', onLoaded)
      resolve(ready)
    }
    const onGone = (): void => finish(false)
    const onLoaded = (): void => finish(!window.isDestroyed() && !window.webContents.isDestroyed())
    window.once('closed', onGone)
    window.webContents.once('destroyed', onGone)
    window.webContents.once('did-finish-load', onLoaded)
  })
}

async function resolveOrCreateOwnerWindow(ownerKey: string): Promise<{
  window: BrowserWindow
  created: boolean
} | null> {
  const live = appWindowByKey(ownerKey)
  if (live) {
    return { window: live.window, created: false }
  }
  if (ownerKey !== MAIN_WINDOW_KEY) {
    return null
  }
  if (!mainWindowOpener || !mainWindowOpener.canOpen()) {
    return null
  }
  const opened = await mainWindowOpener.open()
  if (opened.isDestroyed() || opened.webContents.isDestroyed()) {
    return null
  }
  return { window: opened, created: true }
}

/** Resolve a workspace's owner window, recreate main if needed, focus when requested, and select the workspace there. */
export async function selectWorkspace(
  ws: WorkspaceIdentity,
  options: SelectWorkspaceOptions = {}
): Promise<boolean> {
  const ownerKey = options.tabId ? ownerOfTab(ws, options.tabId) : ownerOf(ws)
  const resolved = await resolveOrCreateOwnerWindow(ownerKey)
  if (!resolved) {
    return false
  }
  const { window, created } = resolved
  if (options.focus) {
    if (process.platform === 'darwin' && !isBackgroundLaunch()) {
      try {
        app.focus({ steal: true })
      } catch {
        // Best-effort; safelyRevealWindow still brings the target forward.
      }
    }
    safelyRevealWindow(window)
  }
  if (created && !(await waitForMainFrameLoaded(window))) {
    return false
  }
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return false
  }
  if (options.deliver) {
    options.deliver(window)
  } else {
    const worktreeId = getWorktreeIdFromHostIdentity(ws)
    const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
    const isFolder = parseWorkspaceKey(worktreeId)?.type === 'folder'
    const isFloating = isFloatingWorkspaceId(worktreeId)
    const repoId =
      options.repoId ??
      (!isFolder && !isFloating && worktreeId.includes('::')
        ? getRepoIdFromWorktreeId(worktreeId)
        : undefined)
    if (repoId !== undefined || isFolder || isFloating) {
      window.webContents.send('ui:activateWorktree', {
        ...(repoId !== undefined ? { repoId } : {}),
        worktreeId,
        ...(executionHostId ? { executionHostId } : {}),
        ...(options.tabId ? { tabId: options.tabId } : {}),
        ...(options.setup ? { setup: options.setup } : {}),
        ...(options.startup ? { startup: options.startup } : {}),
        ...(options.defaultTabs ? { defaultTabs: options.defaultTabs } : {}),
        ...(options.providesInitialSurface ? { providesInitialSurface: true } : {})
      })
    } else if (!options.afterSelect) {
      return false
    }
  }
  options.afterSelect?.(window)
  return true
}
