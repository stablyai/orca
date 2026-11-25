import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { WorkspaceSpaceAnalysis } from '../../../shared/workspace-disk-space/workspace-space-types'
import {
  cancelWorkspaceSpaceScan,
  runWorkspaceSpaceScan
} from '../../workspaces/space-analysis/workspace-space-scan-runner'
import { readWorkspaceSpaceAnalysisSnapshot } from '../../workspaces/space-analysis/workspace-space-analysis-snapshot'

export function registerWorkspaceSpaceHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const snapshotDirectory = store.getProfileStorageDirectory()
  if (ipc === ipcMain) {
    ipcMain.removeHandler('workspaceSpace:cancel')
    ipcMain.removeHandler('workspaceSpace:analyze')
    ipcMain.removeHandler('workspaceSpace:getCachedAnalysis')
  }
  ipc.handle('workspaceSpace:analyze', (event) =>
    runWorkspaceSpaceScan(store, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('workspaceSpace:progress', progress)
      }
    })
  )

  ipc.handle('workspaceSpace:getCachedAnalysis', (): Promise<WorkspaceSpaceAnalysis | null> =>
    readWorkspaceSpaceAnalysisSnapshot(snapshotDirectory)
  )

  ipc.handle('workspaceSpace:cancel', () => cancelWorkspaceSpaceScan())
}
