import { ipcMain } from 'electron'
import {
  registerFilesystemWatcherHandlersOn,
  type WatchUncSettingsStore
} from './filesystem-watcher-ipc-registration'

export function registerFilesystemWatcherHandlers(store?: WatchUncSettingsStore): void {
  registerFilesystemWatcherHandlersOn(ipcMain, store)
}
