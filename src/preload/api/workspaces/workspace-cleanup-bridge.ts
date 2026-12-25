import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { WorkspaceCleanupScanProgress } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupRunFinishedEvent } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { PreloadApi } from '../../api-types'

export const workspaceCleanupApi = {
  scan: (args, onProgress) => {
    if (!onProgress) {
      return ipcRenderer.invoke('workspaceCleanup:scan', args)
    }
    const scanId = args?.scanId ?? crypto.randomUUID()
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: WorkspaceCleanupScanProgress
    ): void => {
      if (progress.scanId === scanId) {
        onProgress(progress)
      }
    }
    ipcRenderer.on('workspaceCleanup:scanProgress', listener)
    return ipcRenderer
      .invoke('workspaceCleanup:scan', { ...args, scanId })
      .finally(() => ipcRenderer.removeListener('workspaceCleanup:scanProgress', listener))
  },
  cancelScan: (scanId) => ipcRenderer.invoke('workspaceCleanup:cancelScan', scanId),
  getCachedScan: () => ipcRenderer.invoke('workspaceCleanup:getCachedScan'),
  dismiss: (args) => ipcRenderer.invoke('workspaceCleanup:dismiss', args),
  clearDismissals: () => ipcRenderer.invoke('workspaceCleanup:clearDismissals'),
  beginRemovalSnapshotPruneBatch: (args) =>
    ipcRenderer.invoke('workspaceCleanup:beginRemovalSnapshotPruneBatch', args),
  recordRemovalSnapshotPrune: (args) =>
    ipcRenderer.invoke('workspaceCleanup:recordRemovalSnapshotPrune', args),
  finishRemovalSnapshotPruneBatch: (args) =>
    ipcRenderer.invoke('workspaceCleanup:finishRemovalSnapshotPruneBatch', args),
  onRunFinished: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      run: WorkspaceCleanupRunFinishedEvent['run']
    ): void => callback(run)
    return subscribeToIpc('workspaceCleanup:runFinished', listener)
  },
  onCodexHistorySizeChanged: (callback) =>
    subscribeToIpc('workspaceCleanup:codexHistorySizeChanged', () => callback())
} satisfies PreloadApi['workspaceCleanup']
