import { ipcMain } from 'electron'
import { registerFilesystemWatcherHandlersOn } from './filesystem-watcher-ipc-registration'

export function registerFilesystemWatcherHandlers(): void {
  registerFilesystemWatcherHandlersOn(ipcMain)
}
