import type { BrowserWindow } from 'electron'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, fullAppWindows } from '../app-window-registry'
import type { RuntimeTrackedWindowSet } from '../runtime-tracked-windows'

export type ProcessRuntimeNotifierState = {
  trackedWindows: RuntimeTrackedWindowSet
  detachClientEvents: () => void
}

export function createRuntimeNotifierTargets(
  runtime: OrcaRuntimeService,
  state: ProcessRuntimeNotifierState
) {
  const resolveLiveWindow = (windowKey: string): BrowserWindow | null =>
    appWindowByKey(windowKey)?.window ?? null

  const sendToWindow = (
    window: BrowserWindow | null,
    channel: string,
    payload?: unknown
  ): boolean => {
    if (!window) {
      return false
    }
    return state.trackedWindows.sendToDeliveryWindow(window, channel, payload)
  }

  const sendToAllFull = (channel: string, payload?: unknown): boolean => {
    let sent = 0
    for (const entry of fullAppWindows()) {
      if (sendToWindow(entry.window, channel, payload)) {
        sent += 1
      }
    }
    return sent > 0
  }

  const sendToMain = (channel: string, payload?: unknown): boolean =>
    sendToWindow(resolveLiveWindow(MAIN_WINDOW_KEY), channel, payload)

  const resolveOwnerWindow = (ws: WorkspaceIdentity): BrowserWindow | null =>
    resolveLiveWindow(runtime.windowOwnership.ownerOf(ws))

  const sendToWorkspaceOwner = (
    ws: WorkspaceIdentity,
    channel: string,
    payload?: unknown
  ): boolean => sendToWindow(resolveOwnerWindow(ws), channel, payload)

  const sendToWorktreeOwner = (worktreeId: string, channel: string, payload?: unknown): boolean =>
    sendToWorkspaceOwner(runtime.resolveWorkspaceIdentity(worktreeId), channel, payload)

  const resolveWindowForWorktree = (worktreeId: string): BrowserWindow | null =>
    resolveOwnerWindow(runtime.resolveWorkspaceIdentity(worktreeId))

  const resolveWindowForTab = (tabId: string): BrowserWindow | null => {
    if (!runtime.windowOwnership.hasNonMainOwners()) {
      return resolveLiveWindow(MAIN_WINDOW_KEY)
    }
    const ws = runtime.findWorkspaceForTab(tabId)
    return ws ? resolveOwnerWindow(ws) : resolveLiveWindow(MAIN_WINDOW_KEY)
  }

  const sendToTabOwner = (tabId: string, channel: string, payload?: unknown): boolean => {
    if (!runtime.windowOwnership.hasNonMainOwners()) {
      return sendToMain(channel, payload)
    }
    const ws = runtime.findWorkspaceForTab(tabId)
    return ws ? sendToWorkspaceOwner(ws, channel, payload) : sendToMain(channel, payload)
  }

  const sendToPtyOwner = (ptyId: string, channel: string, payload?: unknown): boolean => {
    if (!runtime.windowOwnership.hasNonMainOwners()) {
      return sendToMain(channel, payload)
    }
    const ws = runtime.findWorkspaceForPty(ptyId)
    return ws ? sendToWorkspaceOwner(ws, channel, payload) : sendToMain(channel, payload)
  }

  const sendToBrowserPageOwner = (
    browserPageId: string,
    channel: string,
    payload?: unknown
  ): boolean => {
    if (!runtime.windowOwnership.hasNonMainOwners()) {
      return sendToMain(channel, payload)
    }
    const worktreeId = browserManager.getWorktreeIdForTab(browserPageId)
    const ws = worktreeId
      ? runtime.resolveWorkspaceIdentity(worktreeId)
      : runtime.findWorkspaceForBrowserPage(browserPageId)
    return ws ? sendToWorkspaceOwner(ws, channel, payload) : sendToMain(channel, payload)
  }

  const revealTargetArgs = () => ({
    mainWindow: resolveLiveWindow(MAIN_WINDOW_KEY),
    listWorktreePtyIds: (id: string) => runtime.listPtyIdsForWorktree(id),
    reportingWindowId: (id: string) => runtime.windowIdReportingWorkspace(id),
    windowById: state.trackedWindows.windowById,
    fallbackFullWindow: state.trackedWindows.fallbackFullWindow
  })

  return {
    resolveLiveWindow,
    sendToWindow,
    sendToAllFull,
    resolveOwnerWindow,
    sendToWorkspaceOwner,
    sendToWorktreeOwner,
    resolveWindowForWorktree,
    resolveWindowForTab,
    sendToTabOwner,
    sendToPtyOwner,
    sendToBrowserPageOwner,
    revealTargetArgs
  }
}
