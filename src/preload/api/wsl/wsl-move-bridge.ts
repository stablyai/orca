import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  WSL_MOVE_PROGRESS_CHANNEL,
  type WslMovePreview,
  type WslMoveProgressEvent,
  type WslMoveRequest,
  type WslMoveResult,
  type WslMoveUnfinished
} from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMovePendingRendererRewrite,
  WslMoveRecordStoreRewrittenRequest,
  WslMoveRecordStoreRewrittenResult
} from '#shared/wsl-move/wsl-move-renderer-rewrite-types'
import {
  WSL_MOVE_STAYED_WORKSPACES_CHANNEL,
  type WslMoveStayedWorkspace
} from '#shared/wsl-move/wsl-move-stayed-workspace'
import type { WslMoveKeptEdit } from '#shared/wsl-move/wsl-move-kept-edit'
import type { WslBridgeDistroRegistration } from '#shared/wsl-move/wsl-bridge-distro-registration'
import type {
  WslMoveWorktreeRepairRequest,
  WslWorktreeRepairResult
} from '#shared/wsl-move/wsl-worktree-repair-types'
import {
  WSL_MOVE_ORCHESTRATOR_SLEPT_PANES_REQUEST_CHANNEL,
  WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL,
  type WslMoveOrchestratorRecord,
  type WslMoveOrchestratorUserAction
} from '#shared/wsl-move/wsl-move-orchestrator-types'

/** A WSL move and the renderer half of its desktop rewrite; main gates every call. */
export type WslMoveApi = {
  preview: (request: WslMoveRequest) => Promise<WslMovePreview>
  /** Resolves when the move ends; progress arrives through `onProgress` meanwhile. */
  start: (request: WslMoveRequest) => Promise<WslMoveResult>
  /** Committed moves with host steps still pending (automations not back on yet). */
  listUnfinished: () => Promise<WslMoveUnfinished[]>
  /** Unsaved texts older moves left only in this computer's saved session. */
  listKeptEdits: () => Promise<WslMoveKeptEdit[]>
  /** What of workspaces that stayed at a move their hosts don't show yet. */
  listStayedWorkspaces: () => Promise<WslMoveStayedWorkspace[]>
  /** Returns the unsubscribe. */
  onStayedWorkspaces: (listener: (workspaces: WslMoveStayedWorkspace[]) => void) => () => void
  /** A move of any distro is running now; false while the gate is closed. */
  isRunning: () => Promise<boolean>
  /** True when a move of the distro was running and had not asked the host to commit yet. */
  cancel: (distro: string) => Promise<boolean>
  /** Returns the unsubscribe. */
  onProgress: (listener: (event: WslMoveProgressEvent) => void) => () => void
  listPendingRendererRewrites: () => Promise<WslMovePendingRendererRewrite[]>
  recordStoreRewritten: (
    request: WslMoveRecordStoreRewrittenRequest
  ) => Promise<WslMoveRecordStoreRewrittenResult>
  /** The WSL host's Git repairs a repo's Git-for-Windows worktree links; never starts the distro. */
  repairWindowsGitWorktrees: (
    request: WslMoveWorktreeRepairRequest
  ) => Promise<WslWorktreeRepairResult>
  /** Registered distros (reg.exe only, shared for a minute); `fresh` reads now. Null when unreadable or gated. */
  distroRegistrations: (request?: {
    fresh?: boolean
  }) => Promise<WslBridgeDistroRegistration[] | null>
  /** Per-distro state; empty while the gate is closed, null until the orchestrator exists. */
  listOrchestrator: () => Promise<WslMoveOrchestratorRecord[] | null>
  /** Null when refused (gate closed, not the main window, unknown action). */
  orchestratorUserAction: (request: {
    distro: string
    action: WslMoveOrchestratorUserAction
    /** For `added-on-host`: the projects' kind:id keys. */
    projects?: string[]
  }) => Promise<{ record: WslMoveOrchestratorRecord } | null>
  /**
   * The window opened a bridge project of this distro; main never boots it. `byUser` is false for
   * one the window restored itself, which leaves a host set not to connect at launch alone.
   */
  orchestratorProjectOpened: (distro: string, byUser: boolean) => Promise<void>
  /** Returns the unsubscribe. `choicesLoaded` is false while main has not read the saved choices. */
  onOrchestratorStatus: (
    listener: (records: WslMoveOrchestratorRecord[], choicesLoaded: boolean) => void
  ) => () => void
  /** Main asks for the window's slept-pane bindings before an automatic move. */
  onOrchestratorSleptPanesRequest: (listener: (requestId: string) => void) => () => void
  answerOrchestratorSleptPanes: (
    requestId: string,
    /** Null when the window could not collect them. */
    sleptPanes: NonNullable<WslMoveRequest['sleptPanes']> | null
  ) => Promise<void>
}

export const wslMoveApi: WslMoveApi = {
  preview: (request) => ipcRenderer.invoke('wslMove:preview', request),
  start: (request) => ipcRenderer.invoke('wslMove:start', request),
  cancel: (distro) => ipcRenderer.invoke('wslMove:cancel', distro),
  listUnfinished: () => ipcRenderer.invoke('wslMove:listUnfinished'),
  distroRegistrations: (request) => ipcRenderer.invoke('wslMove:distroRegistrations', request),
  listKeptEdits: () => ipcRenderer.invoke('wslMove:listKeptEdits'),
  listStayedWorkspaces: () => ipcRenderer.invoke('wslMove:listStayedWorkspaces'),
  onStayedWorkspaces: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      workspaces: WslMoveStayedWorkspace[]
    ): void => listener(workspaces)
    return subscribeToIpc(WSL_MOVE_STAYED_WORKSPACES_CHANNEL, handler)
  },
  isRunning: () => ipcRenderer.invoke('wslMove:isRunning'),
  onProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: WslMoveProgressEvent): void =>
      listener(progress)
    return subscribeToIpc(WSL_MOVE_PROGRESS_CHANNEL, handler)
  },
  listPendingRendererRewrites: () => ipcRenderer.invoke('wslMove:listPendingRendererRewrites'),
  recordStoreRewritten: (request) => ipcRenderer.invoke('wslMove:recordStoreRewritten', request),
  repairWindowsGitWorktrees: (request) =>
    ipcRenderer.invoke('wslMove:repairWindowsGitWorktrees', request),
  listOrchestrator: () => ipcRenderer.invoke('wslMoveOrchestrator:list'),
  orchestratorUserAction: (request) =>
    ipcRenderer.invoke('wslMoveOrchestrator:userAction', request),
  orchestratorProjectOpened: (distro, byUser) =>
    ipcRenderer.invoke('wslMoveOrchestrator:projectOpened', distro, byUser),
  onOrchestratorStatus: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      records: WslMoveOrchestratorRecord[],
      choicesLoaded?: boolean
    ) => listener(records, choicesLoaded !== false)
    return subscribeToIpc(WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL, handler)
  },
  onOrchestratorSleptPanesRequest: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, request: { requestId: string }) =>
      listener(request.requestId)
    const unsubscribe = subscribeToIpc(WSL_MOVE_ORCHESTRATOR_SLEPT_PANES_REQUEST_CHANNEL, handler)
    // Main waits for this before asking, so a page still loading is never asked and timed out.
    void ipcRenderer.invoke('wslMoveOrchestrator:sleptPanesReady').catch(() => {})
    return unsubscribe
  },
  answerOrchestratorSleptPanes: (requestId, sleptPanes) =>
    ipcRenderer.invoke('wslMoveOrchestrator:answerSleptPanes', { requestId, sleptPanes })
}
