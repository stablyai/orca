import { ipcMain } from 'electron'
import { registerFilesystemWatcherHandlersOn } from '../../../backend/backend-filesystem-ipc-registration'

export function registerFilesystemWatcherHandlers(): void {
  registerFilesystemWatcherHandlersOn(ipcMain)
}
