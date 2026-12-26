import { ipcMain } from 'electron'
import { FILESYSTEM_DOWNLOAD_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { DownloadSessionContext } from './filesystem-handler-context'

function clearChannels(channels: readonly string[]): void {
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
}

export function registerLazyFilesystemSecondaryHandlers(context: DownloadSessionContext): void {
  clearChannels(FILESYSTEM_DOWNLOAD_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_DOWNLOAD_CHANNELS, async (ipc) => {
    const { registerFilesystemDownloadHandlers } =
      await import('./downloads/filesystem-download-handlers')
    registerFilesystemDownloadHandlers(context, ipc)
  })
}
