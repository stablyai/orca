import { ipcMain } from 'electron'
import type { WatchedRootCatalog } from '../../../filesystem/local-watchers/standalone-terminal-root'
import { registerFilesystemWatcherHandlersOn } from './filesystem-watcher-ipc-registration'

export function registerFilesystemWatcherHandlers(store: WatchedRootCatalog): void {
  registerFilesystemWatcherHandlersOn(ipcMain, store)
}
