import type { BrowserWindow } from 'electron'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, fullAppWindows } from '../app-window-registry'
import { ownerOf } from '../app-window-routing'

export type WindowSendFn = (channel: string, ...values: unknown[]) => boolean

export type ProcessRuntimeNotifierState = {
  readonly sendersByWindow: WeakMap<BrowserWindow, WindowSendFn>
  /** Covers tests that attach an unregistered BrowserWindow directly without app-window-registry. */
  unregisteredMainFallback: BrowserWindow | null
}

export function createRuntimeNotifierTargets(
  runtime: OrcaRuntimeService,
  state: ProcessRuntimeNotifierState
) {
  const resolveLiveWindow = (windowKey: string): BrowserWindow | null => {
    const registered = appWindowByKey(windowKey)?.window ?? null
    if (registered) {
      return registered
    }
    if (
      windowKey === MAIN_WINDOW_KEY &&
      state.unregisteredMainFallback &&
      !state.unregisteredMainFallback.isDestroyed()
    ) {
      return state.unregisteredMainFallback
    }
    return null
  }

  const sendToWindow = (
    window: BrowserWindow | null,
    channel: string,
    ...values: unknown[]
  ): boolean => {
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      return false
    }
    const managedSend = state.sendersByWindow.get(window)
    if (managedSend) {
      return managedSend(channel, ...values)
    }
    try {
      window.webContents.send(channel, ...values)
      return true
    } catch {
      return false
    }
  }

  const sendToAllFull = (channel: string, ...values: unknown[]): boolean => {
    let sent = 0
    const sentWindows = new Set<BrowserWindow>()
    for (const entry of fullAppWindows()) {
      if (sendToWindow(entry.window, channel, ...values)) {
        sent += 1
      }
      sentWindows.add(entry.window)
    }
    if (
      state.unregisteredMainFallback &&
      !sentWindows.has(state.unregisteredMainFallback) &&
      sendToWindow(state.unregisteredMainFallback, channel, ...values)
    ) {
      sent += 1
    }
    return sent > 0
  }

  const sendToMain = (channel: string, ...values: unknown[]): boolean =>
    sendToWindow(resolveLiveWindow(MAIN_WINDOW_KEY), channel, ...values)

  const resolveOwnerWindow = (ws: WorkspaceIdentity): BrowserWindow | null =>
    resolveLiveWindow(ownerOf(ws))

  const sendToWorkspaceOwner = (
    ws: WorkspaceIdentity,
    channel: string,
    ...values: unknown[]
  ): boolean => sendToWindow(resolveOwnerWindow(ws), channel, ...values)

  const sendToWorktreeOwner = (
    worktreeId: string,
    channel: string,
    ...values: unknown[]
  ): boolean =>
    sendToWorkspaceOwner(runtime.resolveWorkspaceIdentity(worktreeId), channel, ...values)

  const resolveWindowForWorktree = (worktreeId: string): BrowserWindow | null =>
    resolveOwnerWindow(runtime.resolveWorkspaceIdentity(worktreeId))

  const sendToTabOwner = (tabId: string, channel: string, ...values: unknown[]): boolean => {
    const ws = runtime.findWorkspaceForTab(tabId)
    return ws ? sendToWorkspaceOwner(ws, channel, ...values) : sendToMain(channel, ...values)
  }

  const sendToPtyOwner = (ptyId: string, channel: string, ...values: unknown[]): boolean => {
    const ws = runtime.findWorkspaceForPty(ptyId)
    return ws ? sendToWorkspaceOwner(ws, channel, ...values) : sendToMain(channel, ...values)
  }

  const sendToBrowserPageOwner = (
    browserPageId: string,
    channel: string,
    ...values: unknown[]
  ): boolean => {
    const worktreeId = browserManager.getWorktreeIdForTab(browserPageId)
    const ws = worktreeId
      ? runtime.resolveWorkspaceIdentity(worktreeId)
      : runtime.findWorkspaceForBrowserPage(browserPageId)
    return ws ? sendToWorkspaceOwner(ws, channel, ...values) : sendToMain(channel, ...values)
  }

  return {
    resolveLiveWindow,
    sendToWindow,
    sendToAllFull,
    resolveOwnerWindow,
    sendToWorkspaceOwner,
    sendToWorktreeOwner,
    resolveWindowForWorktree,
    sendToTabOwner,
    sendToPtyOwner,
    sendToBrowserPageOwner
  }
}
