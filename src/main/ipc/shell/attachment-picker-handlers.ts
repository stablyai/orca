import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { translateMain } from '../../i18n/main-i18n'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'
import { attachmentDialogDefaultPath } from './attachment-dialog-default-path'

/** The workspace a caller hands an attachment picker to open in; absent when it knows none. */
type AttachmentPickerArgs = { defaultPath?: string }

/**
 * The composer, terminal and markdown-image pickers. Native dialogs avoid Electron prompt/file-input
 * reliability issues; defaultPath opens each in the caller's workspace, not the OS's last-used folder.
 */
export function registerAttachmentPickerHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'shell:pickAttachment',
    async (event, args?: AttachmentPickerArgs): Promise<string | null> => {
      const defaultPath = await attachmentDialogDefaultPath(args?.defaultPath)
      const result = await showSingleFlightOpenDialog(
        {
          defaultPath,
          properties: ['openFile']
        },
        BrowserWindow.fromWebContents(event.sender)
      )
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      return result.filePaths[0]
    }
  )

  // Keep single-file callers, including interpreter selection, on pickAttachment.
  ipc.handle(
    'shell:pickAttachments',
    async (event, args?: AttachmentPickerArgs): Promise<string[]> => {
      const defaultPath = await attachmentDialogDefaultPath(args?.defaultPath)
      const result = await showSingleFlightOpenDialog(
        {
          defaultPath,
          properties: ['openFile', 'multiSelections']
        },
        BrowserWindow.fromWebContents(event.sender)
      )
      return result.canceled ? [] : result.filePaths
    }
  )

  ipc.handle(
    'shell:pickImage',
    async (event, args?: AttachmentPickerArgs): Promise<string | null> => {
      const defaultPath = await attachmentDialogDefaultPath(args?.defaultPath)
      const result = await showSingleFlightOpenDialog(
        {
          defaultPath,
          properties: ['openFile'],
          filters: [
            {
              name: translateMain('native.dialog.images', 'Images'),
              extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']
            }
          ]
        },
        BrowserWindow.fromWebContents(event.sender)
      )
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      return result.filePaths[0]
    }
  )
}
