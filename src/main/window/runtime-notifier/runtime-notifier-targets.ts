import type {
  RuntimeNotifierBroadcastChannel as BroadcastCh,
  RuntimeNotifierWindowChannel as WinCh
} from '#shared/backend/backend-window-relay-channels'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceSleepNotice } from '../../../shared/workspace/lifecycle/workspace-sleep'
import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import type { RendererReplySource } from '../renderer-relays/renderer-reply-source'

export type RuntimeNotifierWindow = PtyRendererDelivery & Partial<FanoutEventSource>

export type RuntimeNotifierWindowsPort = {
  readonly replySource: RendererReplySource
  windowByKey: (windowKey: string) => RuntimeNotifierWindow | null
  windowById: (id: number) => RuntimeNotifierWindow | null
  fallbackFullWindow: () => RuntimeNotifierWindow | null
  sendToWindow: (target: PtyRendererDelivery, channel: WinCh, payload?: unknown) => boolean
  sendToAllAppRenderers: (channel: BroadcastCh, payload?: unknown) => boolean
  raiseWindow: (window: RuntimeNotifierWindow) => void
  worktreeIdForBrowserPage?: (browserPageId: string) => string | undefined
}

export type ProcessRuntimeNotifierState = {
  windows: RuntimeNotifierWindowsPort
  detachClientEvents: () => void
}

export function createRuntimeNotifierTargets(
  runtime: OrcaRuntimeService,
  state: ProcessRuntimeNotifierState
) {
  const { windowOwnership } = runtime.parts.window
  const resolveLiveWindow = (windowKey: string): RuntimeNotifierWindow | null =>
    state.windows.windowByKey(windowKey)

  const sendToWindow = (
    window: RuntimeNotifierWindow | null,
    channel: WinCh,
    payload?: unknown
  ): boolean => {
    if (!window) {
      return false
    }
    return state.windows.sendToWindow(window, channel, payload)
  }

  const sendToAllAppRenderers = (channel: BroadcastCh, payload?: unknown): boolean =>
    state.windows.sendToAllAppRenderers(channel, payload)

  const sendToMain = (channel: WinCh, payload?: unknown): boolean =>
    sendToWindow(resolveLiveWindow(MAIN_WINDOW_KEY), channel, payload)

  const resolveOwnerWindow = (ws: WorkspaceIdentity): RuntimeNotifierWindow | null =>
    resolveLiveWindow(windowOwnership.ownerOf(ws))

  const sendToWorkspaceOwner = (
    ws: WorkspaceIdentity,
    channel: WinCh,
    payload?: unknown
  ): boolean => sendToWindow(resolveOwnerWindow(ws), channel, payload)

  const sendToWorktreeOwner = (worktreeId: string, channel: WinCh, payload?: unknown): boolean =>
    sendToWorkspaceOwner(
      runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId),
      channel,
      payload
    )

  /** The workspace's window, and for its sleep the tab windows whose terminals stop with it. */
  const sendWorkspaceSleep = (notice: WorkspaceSleepNotice): boolean => {
    const ws = runtime.parts.catalog.resolveWorkspaceIdentity(notice.worktreeId)
    if (notice.phase !== 'failed') {
      const [, ...tabWindows] = windowOwnership.groups.windowsDrawing(ws)
      for (const windowKey of tabWindows) {
        sendToWindow(resolveLiveWindow(windowKey), 'ui:workspaceSleep', notice)
      }
    }
    return sendToWorkspaceOwner(ws, 'ui:workspaceSleep', notice)
  }

  const resolveWindowForWorktree = (worktreeId: string): RuntimeNotifierWindow | null =>
    resolveOwnerWindow(runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId))

  // A tab, pane or PTY goes to the window drawing its tab, which in a split workspace may be a tab window.
  const resolveTabOwnerWindow = (
    ws: WorkspaceIdentity,
    tabId: string
  ): RuntimeNotifierWindow | null => resolveLiveWindow(windowOwnership.groups.ownerOfTab(ws, tabId))

  const resolveWindowForWorktreeTab = (
    worktreeId: string,
    tabId: string,
    hostId?: ExecutionHostId | null
  ): RuntimeNotifierWindow | null =>
    resolveTabOwnerWindow(runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId, hostId), tabId)

  /** A file open in a tab window opens (focuses) there; otherwise in the workspace's window. */
  const sendToWorktreeFileOwner = <
    P extends { filePath: string; runtimeEnvironmentId?: string | null }
  >(
    worktreeId: string,
    channel: WinCh,
    payload: P
  ): boolean => {
    const ws = runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
    const windowKey = windowOwnership.groups.ownerOfFile(ws, payload)
    return sendToWindow(resolveLiveWindow(windowKey), channel, payload)
  }

  /** A pane's window, or with no pane the workspace's (resuming every sleeping agent in it). */
  const resolveWindowForWorktreePane = (
    worktreeId: string,
    paneKey: string | null | undefined
  ): RuntimeNotifierWindow | null => {
    const tabId = paneKey ? parsePaneKey(paneKey)?.tabId : undefined
    return tabId
      ? resolveWindowForWorktreeTab(worktreeId, tabId)
      : resolveWindowForWorktree(worktreeId)
  }

  const sendToWorktreeTabOwner = (
    worktreeId: string,
    tabId: string,
    channel: WinCh,
    payload?: unknown
  ): boolean => sendToWindow(resolveWindowForWorktreeTab(worktreeId, tabId), channel, payload)

  /** A tab event whose payload names its workspace and tab. */
  const sendTabEvent = <P extends { worktreeId: string; tabId: string }>(
    channel: WinCh,
    payload: P
  ): boolean => sendToWorktreeTabOwner(payload.worktreeId, payload.tabId, channel, payload)

  const resolveWindowForTab = (tabId: string): RuntimeNotifierWindow | null => {
    if (!windowOwnership.hasNonMainOwners()) {
      return resolveLiveWindow(MAIN_WINDOW_KEY)
    }
    const ws = runtime.parts.tabs.findWorkspaceForTab(tabId)
    return ws ? resolveTabOwnerWindow(ws, tabId) : resolveLiveWindow(MAIN_WINDOW_KEY)
  }

  const sendToTabOwner = (tabId: string, channel: WinCh, payload?: unknown): boolean =>
    sendToWindow(resolveWindowForTab(tabId), channel, payload)

  const sendToPtyOwner = (ptyId: string, channel: WinCh, payload?: unknown): boolean => {
    if (!windowOwnership.hasNonMainOwners()) {
      return sendToMain(channel, payload)
    }
    const owner = windowOwnership.groups.ownerOfPty(ptyId)
    if (owner !== undefined) {
      return sendToWindow(resolveLiveWindow(owner), channel, payload)
    }
    const ws = runtime.parts.tabs.findWorkspaceForPty(ptyId)
    return ws ? sendToWorkspaceOwner(ws, channel, payload) : sendToMain(channel, payload)
  }

  const sendToBrowserPageOwner = (
    browserPageId: string,
    channel: WinCh,
    payload?: unknown
  ): boolean => {
    if (!windowOwnership.hasNonMainOwners()) {
      return sendToMain(channel, payload)
    }
    const worktreeId = state.windows.worktreeIdForBrowserPage?.(browserPageId)
    const ws = worktreeId
      ? runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
      : runtime.parts.tabs.findWorkspaceForBrowserPage(browserPageId)
    return ws
      ? sendToWindow(
          resolveLiveWindow(windowOwnership.groups.ownerOfBrowserPage(ws, browserPageId)),
          channel,
          payload
        )
      : sendToMain(channel, payload)
  }

  const revealTargetArgs = () => ({
    mainWindow: resolveLiveWindow(MAIN_WINDOW_KEY),
    listWorktreePtyIds: (id: string) => runtime.parts.graph.listPtyIdsForWorktree(id),
    reportingWindowId: (id: string) => runtime.parts.window.windowIdReportingWorkspace(id),
    windowById: state.windows.windowById,
    fallbackFullWindow: state.windows.fallbackFullWindow
  })

  return {
    get replySource() {
      return state.windows.replySource
    },
    resolveLiveWindow,
    sendToWindow,
    sendToAllAppRenderers,
    resolveOwnerWindow,
    sendToWorkspaceOwner,
    sendToWorktreeOwner,
    sendWorkspaceSleep,
    resolveWindowForWorktree,
    resolveWindowForTab,
    resolveWindowForWorktreeTab,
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
