import { ipcMain } from 'electron'
import type {
  ProjectOrderFileState,
  RecordProjectOrderFileResult
} from '../../../shared/project-order-file/canonical-project-order'
import { isWslMoveWindowWriteHeld } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import type { ProjectOrderFileSync } from '../../project-order-file/project-order-file-sync'
import { sendToAllFullWindows } from '../../window/app-window-routing'

export function registerProjectOrderFileHandlers(projectOrderFileSync: ProjectOrderFileSync): void {
  projectOrderFileSync.subscribe((state) => {
    sendToAllFullWindows('repos:projectOrderFileChanged', state)
  })

  ipcMain.handle('repos:getProjectOrderFile', (): Promise<ProjectOrderFileState> => {
    return projectOrderFileSync.getState()
  })

  ipcMain.handle(
    'repos:recordProjectOrderFile',
    async (_event, args: { orderedKeys?: unknown }): Promise<RecordProjectOrderFileResult> => {
      if (isWslMoveWindowWriteHeld()) {
        const state = await projectOrderFileSync.getState()
        return { ...state, written: false, writeError: 'wsl-move-write-held' }
      }
      const keys = Array.isArray(args?.orderedKeys)
        ? args.orderedKeys.filter((item): item is string => typeof item === 'string')
        : []
      return projectOrderFileSync.recordOrder(keys, { isWriteHeld: isWslMoveWindowWriteHeld })
    }
  )
}
