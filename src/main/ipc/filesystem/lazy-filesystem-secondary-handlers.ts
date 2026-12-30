import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from './filesystem-handler-context'

const FILESYSTEM_DOWNLOAD_CHANNELS = [
  'fs:downloadFile',
  'fs:saveDownloadedFile',
  'fs:startDownloadedFile',
  'fs:appendDownloadedFileChunk',
  'fs:finishDownloadedFile',
  'fs:cancelDownloadedFile'
] as const

function clearChannels(channels: readonly string[]): void {
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
}

export function registerLazyFilesystemSecondaryHandlers(context: FilesystemHandlerContext): void {
  clearChannels(FILESYSTEM_DOWNLOAD_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_DOWNLOAD_CHANNELS, async (ipc) => {
    const { registerFilesystemDownloadHandlers } =
      await import('./downloads/filesystem-download-handlers')
    registerFilesystemDownloadHandlers(context, ipc)
  })
}
