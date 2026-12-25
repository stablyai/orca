import type { BrowserWindow } from 'electron'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  type TerminalPaneRevealTarget,
  windowTabIdForTerminalReveal
} from '../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceSleepNotice } from '../../../shared/workspace/lifecycle/workspace-sleep'
import { getLoadedBrowserHub } from '../../browser/hub/browser-hub-loader'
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

  /** The workspace's window, and for its sleep the tab windows whose terminals stop with it. */
  const sendWorkspaceSleep = (notice: WorkspaceSleepNotice): boolean => {
    const ws = runtime.resolveWorkspaceIdentity(notice.worktreeId)
    if (notice.phase !== 'failed') {
      const [, ...tabWindows] = runtime.windowOwnership.groups.windowsDrawing(ws)
      for (const windowKey of tabWindows) {
        sendToWindow(resolveLiveWindow(windowKey), 'ui:workspaceSleep', notice)
      }
    }
    return sendToWorkspaceOwner(ws, 'ui:workspaceSleep', notice)
  }

  const resolveWindowForWorktree = (worktreeId: string): BrowserWindow | null =>
    resolveOwnerWindow(runtime.resolveWorkspaceIdentity(worktreeId))

  // A tab, pane or PTY goes to the window drawing its tab, which in a split workspace may be a tab window.
  const resolveTabOwnerWindow = (ws: WorkspaceIdentity, tabId: string): BrowserWindow | null =>
    resolveLiveWindow(runtime.windowOwnership.groups.ownerOfTab(ws, tabId))

  const resolveWindowForWorktreeTab = (
    worktreeId: string,
    tabId: string,
    hostId?: ExecutionHostId | null
  ): BrowserWindow | null =>
    resolveTabOwnerWindow(runtime.resolveWorkspaceIdentity(worktreeId, hostId), tabId)

  const resolveWindowForTerminalReveal = ({
    worktreeId,
    tabId,
    executionHostId
  }: TerminalPaneRevealTarget): BrowserWindow | null => {
    const paired = parseExecutionHostId(executionHostId)?.kind === 'runtime'
    return resolveWindowForWorktreeTab(
      worktreeId,
      windowTabIdForTerminalReveal(tabId, paired),
      executionHostId
    )
  }

  /** A file open in a tab window opens (focuses) there; otherwise in the workspace's window. */
  const sendToWorktreeFileOwner = <
    P extends { filePath: string; runtimeEnvironmentId?: string | null }
  >(
    worktreeId: string,
    channel: string,
    payload: P
  ): boolean => {
    const ws = runtime.resolveWorkspaceIdentity(worktreeId)
    const windowKey = runtime.windowOwnership.groups.ownerOfFile(ws, payload)
    return sendToWindow(resolveLiveWindow(windowKey), channel, payload)
  }

  /** A pane's window, or with no pane the workspace's (resuming every sleeping agent in it). */
  const resolveWindowForWorktreePane = (
    worktreeId: string,
    paneKey: string | null | undefined
  ): BrowserWindow | null => {
    const tabId = paneKey ? parsePaneKey(paneKey)?.tabId : undefined
    return tabId
      ? resolveWindowForWorktreeTab(worktreeId, tabId)
      : resolveWindowForWorktree(worktreeId)
  }

  const sendToWorktreeTabOwner = (
    worktreeId: string,
    tabId: string,
    channel: string,
    payload?: unknown
  ): boolean => sendToWindow(resolveWindowForWorktreeTab(worktreeId, tabId), channel, payload)

  /** A tab event whose payload names its workspace and tab. */
  const sendTabEvent = <P extends { worktreeId: string; tabId: string }>(
    channel: string,
    payload: P
  ): boolean => sendToWorktreeTabOwner(payload.worktreeId, payload.tabId, channel, payload)

  const resolveWindowForTab = (tabId: string): BrowserWindow | null => {
    if (!runtime.windowOwnership.hasNonMainOwners()) {
      return resolveLiveWindow(MAIN_WINDOW_KEY)
    }
    const ws = runtime.findWorkspaceForTab(tabId)
    return ws ? resolveTabOwnerWindow(ws, tabId) : resolveLiveWindow(MAIN_WINDOW_KEY)
  }

  const sendToTabOwner = (tabId: string, channel: string, payload?: unknown): boolean =>
    sendToWindow(resolveWindowForTab(tabId), channel, payload)

  const sendToPtyOwner = (ptyId: string, channel: string, payload?: unknown): boolean => {
    if (!runtime.windowOwnership.hasNonMainOwners()) {
      return sendToMain(channel, payload)
    }
    const owner = runtime.windowOwnership.groups.ownerOfPty(ptyId)
    if (owner !== undefined) {
      return sendToWindow(resolveLiveWindow(owner), channel, payload)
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
    const worktreeId = getLoadedBrowserHub()?.browserManager.getWorktreeIdForTab(browserPageId)
    const ws = worktreeId
      ? runtime.resolveWorkspaceIdentity(worktreeId)
      : runtime.findWorkspaceForBrowserPage(browserPageId)
    return ws
      ? sendToWindow(
          resolveLiveWindow(runtime.windowOwnership.groups.ownerOfBrowserPage(ws, browserPageId)),
          channel,
          payload
        )
      : sendToMain(channel, payload)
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
    sendWorkspaceSleep,
    resolveWindowForWorktree,
    resolveWindowForTab,
    resolveWindowForWorktreeTab,
    resolveWindowForTerminalReveal,
    resolveWindowForWorktreePane,
    sendToWorktreeTabOwner,
    sendTabEvent,
    sendToWorktreeFileOwner,
    sendToTabOwner,
    sendToPtyOwner,
    sendToBrowserPageOwner,
    revealTargetArgs
  }
}
