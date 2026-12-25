import { FILESYSTEM_WRITE_CHANNELS } from '../../../../shared/backend/backend-filesystem-ipc-channels'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { LazyFilesystemIpcGroupRegistrar } from '../source-control/filesystem-git-ipc-registration'
import {
  clearFilesystemChannels,
  type FilesystemIpcRegistrar
} from '../watchers/filesystem-watcher-ipc-registration'

/** Clears and lazily registers file write, mutation, import, and upload handlers on Electron `ipcMain` or the backend registrar. */
export function registerFilesystemWriteHandlersOn(
  context: FilesystemHandlerContext,
  registrar: FilesystemIpcRegistrar,
  registerLazy: LazyFilesystemIpcGroupRegistrar
): void {
  clearFilesystemChannels(registrar, FILESYSTEM_WRITE_CHANNELS)
  registerLazy(FILESYSTEM_WRITE_CHANNELS, async (ipc) => {
    const { registerFilesystemWriteHandlers } = await import('./filesystem-write-handlers')
    registerFilesystemWriteHandlers(context, ipc)
  })
}
