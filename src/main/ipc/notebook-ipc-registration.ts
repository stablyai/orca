import { NOTEBOOK_IPC_CHANNELS } from '../../shared/backend/backend-notebook-ipc-channels'
import type { Store } from '../persistence/loading-store/store'
import type { LazyFilesystemIpcGroupRegistrar } from './filesystem/source-control/filesystem-git-ipc-registration'
import {
  clearFilesystemChannels,
  type FilesystemIpcRegistrar
} from './filesystem/watchers/filesystem-watcher-ipc-registration'

/** Clears and lazily registers notebook IPC handlers on Electron `ipcMain` or the backend registrar. */
export function registerNotebookHandlersOn(
  store: Store,
  registrar: FilesystemIpcRegistrar,
  registerLazy: LazyFilesystemIpcGroupRegistrar,
  options?: { onLoaded?: () => void; isDisposed?: () => boolean }
): void {
  clearFilesystemChannels(registrar, NOTEBOOK_IPC_CHANNELS)
  registerLazy(NOTEBOOK_IPC_CHANNELS, async (ipc) => {
    options?.onLoaded?.()
    const { registerNotebookHandlers } = await import('./notebook')
    registerNotebookHandlers(store, ipc, options)
  })
}
