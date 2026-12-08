import { ipcMain } from 'electron'
import type { ProjectOrderFileState } from '../../../shared/project-order-file/canonical-project-order'
import type { ProjectOrderFileSync } from '../../project-order-file/project-order-file-sync'
import { sendToTrustedUIRenderer } from '../ui'

export function registerProjectOrderFileHandlers(projectOrderFileSync: ProjectOrderFileSync): void {
  projectOrderFileSync.subscribe((state) => {
    sendToTrustedUIRenderer('repos:projectOrderFileChanged', state)
  })

  ipcMain.handle('repos:getProjectOrderFile', (): Promise<ProjectOrderFileState> => {
    return projectOrderFileSync.getState()
  })

  ipcMain.handle(
    'repos:recordProjectOrderFile',
    (_event, args: { orderedKeys?: unknown }): Promise<ProjectOrderFileState> => {
      const keys = Array.isArray(args?.orderedKeys)
        ? args.orderedKeys.filter((item): item is string => typeof item === 'string')
        : []
      return projectOrderFileSync.recordOrder(keys)
    }
  )
}
