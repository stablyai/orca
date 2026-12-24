import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceScanProgress
} from '../../../shared/workspace-disk-space/workspace-space-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSpaceChange } from '../../../shared/workspace-disk-space/workspace-space-change'
import type { PreloadApi } from '../../api-types'

export const workspaceSpaceApi = {
  analyze: () => ipcRenderer.invoke('workspaceSpace:analyze'),
  getCachedAnalysis: () => ipcRenderer.invoke('workspaceSpace:getCachedAnalysis'),
  cancel: () => ipcRenderer.invoke('workspaceSpace:cancel'),
  openWindow: () => ipcRenderer.invoke('workspaceSpace:openWindow'),
  publishWindowState: (state: unknown) =>
    ipcRenderer.invoke('workspaceSpace:publishWindowState', state),
  requestWindowState: () => ipcRenderer.invoke('workspaceSpace:requestWindowState'),
  revealWorktree: (
    worktreeId: string,
    executionHostId?: ExecutionHostId,
    change?: WorkspaceSpaceChange
  ) => ipcRenderer.invoke('workspaceSpace:revealWorktree', worktreeId, executionHostId, change),
  requestWorktreeRefresh: () => ipcRenderer.invoke('workspaceSpace:requestWorktreeRefresh'),
  requestIssueRefresh: (worktreeId: string, executionHostId?: ExecutionHostId) =>
    ipcRenderer.invoke('workspaceSpace:requestIssueRefresh', worktreeId, executionHostId),
  publishWindowAnalysis: (analysis: WorkspaceSpaceAnalysis) =>
    ipcRenderer.invoke('workspaceSpace:publishWindowAnalysis', analysis),
  onWindowAnalysis: (callback: (analysis: WorkspaceSpaceAnalysis) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, analysis: WorkspaceSpaceAnalysis): void =>
      callback(analysis)
    return subscribeToIpc('workspaceSpace:windowAnalysis', listener)
  },
  onWindowStateRequested: (callback: () => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('workspaceSpace:windowStateRequested', listener)
  },
  onWindowClosed: (callback: () => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('workspaceSpace:windowClosed', listener)
  },
  onWindowState: (callback: (state: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown): void => callback(state)
    return subscribeToIpc('workspaceSpace:windowState', listener)
  },
  onRevealWorktree: (
    callback: (
      worktreeId: string,
      executionHostId?: ExecutionHostId,
      change?: WorkspaceSpaceChange
    ) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      worktreeId: string,
      executionHostId?: ExecutionHostId,
      change?: WorkspaceSpaceChange
    ): void => callback(worktreeId, executionHostId, change)
    return subscribeToIpc('workspaceSpace:revealWorktree', listener)
  },
  onWorktreeRefreshRequested: (callback: () => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('workspaceSpace:worktreeRefreshRequested', listener)
  },
  onIssueRefreshRequested: (
    callback: (worktreeId: string, executionHostId?: ExecutionHostId) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      worktreeId: string,
      executionHostId?: ExecutionHostId
    ): void => callback(worktreeId, executionHostId)
    return subscribeToIpc('workspaceSpace:issueRefreshRequested', listener)
  },
  onProgress: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: WorkspaceSpaceScanProgress
    ): void => callback(progress)
    return subscribeToIpc('workspaceSpace:progress', listener)
  }
} satisfies PreloadApi['workspaceSpace']
