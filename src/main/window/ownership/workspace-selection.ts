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
import { appWindowByKey, isAppWindowRendererCrashed } from '../app-window-registry'
import { ownerOfTab } from '../app-window-routing'
import { requestWorkspaceActivationReply } from './workspace-activation-reply-router'
import type { WorkspaceActivationReply } from '../../../shared/window-ownership/workspace-activation-result'

export type SelectWorkspaceMainWindowOpener = {
  canOpen: () => boolean
  open: () => BrowserWindow | Promise<BrowserWindow>
}

export type SelectWorkspaceOptions = {
  focus?: boolean
  /** Wait for the owner renderer to report whether it actually activated the workspace. */
  awaitActivation?: boolean
  /** Optional tab id to reveal inside the window that owns that tab (may be a tab window). */
  tabId?: string
  /** Route to the window that owns this tab without asking it to reveal the tab; when that tab
   *  window can't take the call (e.g. crashed), land in the workspace's window instead. */
  ownerTabId?: string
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
    if (isAppWindowRendererCrashed(live)) {
      if (ownerKey === MAIN_WINDOW_KEY) {
        live.window.webContents.reload()
        return { window: live.window, created: true }
      }
      return null
    }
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
export async function selectWorkspaceWithResult(
  ws: WorkspaceIdentity,
  options: SelectWorkspaceOptions = {}
): Promise<WorkspaceActivationReply> {
  const ownerKey = ownerOfTab(ws, options.tabId ?? options.ownerTabId)
  let resolved = await resolveOrCreateOwnerWindow(ownerKey)
  if (!resolved && options.ownerTabId) {
    // The tab-owner lookup without a tab is the workspace's own window.
    const workspaceKey = ownerOfTab(ws, undefined)
    resolved = workspaceKey === ownerKey ? null : await resolveOrCreateOwnerWindow(workspaceKey)
  }
  if (!resolved) {
    return { ok: false, reason: 'unavailable' }
  }
  const { window, created } = resolved
  if (options.focus) {
    const background = isBackgroundLaunch()
    if (process.platform === 'darwin' && !background) {
      try {
        app.focus({ steal: true })
      } catch {
        // Best-effort; safelyRevealWindow still brings the target forward.
      }
    }
    safelyRevealWindow(window)
    // On Linux (Wayland/X11) and Windows, request app activation after the window is visible, then refocus and raise it.
    if (process.platform !== 'darwin' && !background) {
      try {
        app.focus()
      } catch {
        // Best-effort; BrowserWindow focus below may still work.
      }
      if (!window.isDestroyed()) {
        window.focus()
        try {
          window.moveTop?.()
        } catch {
          // Best-effort z-order raise on X11/Windows.
        }
      }
    }
  }
  if (created && !(await waitForMainFrameLoaded(window))) {
    return { ok: false, reason: 'unavailable' }
  }
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return { ok: false, reason: 'unavailable' }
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
      const payload = {
        ...(repoId !== undefined ? { repoId } : {}),
        worktreeId,
        ...(executionHostId ? { executionHostId } : {}),
        ...(options.tabId ? { tabId: options.tabId } : {}),
        ...(options.setup ? { setup: options.setup } : {}),
        ...(options.startup ? { startup: options.startup } : {}),
        ...(options.defaultTabs ? { defaultTabs: options.defaultTabs } : {}),
        ...(options.providesInitialSurface ? { providesInitialSurface: true } : {})
      }
      if (options.awaitActivation) {
        const reply = await requestWorkspaceActivationReply(window, (requestId) => {
          window.webContents.send('ui:activateWorktree', { ...payload, requestId })
        })
        if (!reply.ok) {
          return reply
        }
      } else {
        window.webContents.send('ui:activateWorktree', payload)
      }
    } else if (!options.afterSelect) {
      return { ok: false, reason: 'workspace-missing' }
    }
  }
  options.afterSelect?.(window)
  return { ok: true }
}

export async function selectWorkspace(
  ws: WorkspaceIdentity,
  options: SelectWorkspaceOptions = {}
): Promise<boolean> {
  return (await selectWorkspaceWithResult(ws, options)).ok
}
