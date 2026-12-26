import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const WSL_DRIVE_PROJECT_HANDLER_CHANNELS = [
  'wslDriveProject:preview',
  'wslDriveProject:convert',
  'wslDriveProject:repairWorktrees',
  'wslDriveProject:checkWorktreeMoves',
  'wslDriveProject:moveWorktrees',
  'wslDriveProject:worktreeMoveNotices',
  'wslDriveProject:dismissWorktreeMoveNotice',
  'wslDriveProject:alignLineEndings',
  'wslDriveProject:mappedDrives',
  'wslDriveProject:ackRetiredNotices'
] as const

export const WSL_DRIVE_UNC_CONVERSION_CHANNELS = [
  'wslDriveUnc:convert',
  'wslDriveUnc:listPendingRendererRewrites',
  'wslDriveUnc:recordStoreRewritten'
] as const

export function registerLazyWslDriveProjectHandlers(
  store: Store,
  runtime: OrcaRuntimeService
): void {
  const channels = [...WSL_DRIVE_PROJECT_HANDLER_CHANNELS, ...WSL_DRIVE_UNC_CONVERSION_CHANNELS]
  for (const channel of channels) {
    ipcMain.removeHandler?.(channel)
  }
  registerLazyIpcHandleGroup(channels, async (ipc) => {
    const { registerWslDriveProjectHandlers } = await import('./wsl-drive-project-handlers')
    registerWslDriveProjectHandlers(store, runtime, ipc)
  })
}
