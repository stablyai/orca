import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'
import { translateMain } from '../../i18n/main-i18n'
import {
  CUSTOM_ACP_AGENT_ICON_MAX_BYTES,
  CUSTOM_ACP_AGENT_ICON_MIME_TYPES,
  CUSTOM_ACP_AGENT_ICON_PICK_FAILURE_COPY,
  type CustomAcpAgentIconPickFailureCode,
  type CustomAcpAgentIconPickResult
} from '../../../shared/agent-launch/catalog/custom-acp-agent-icon'

function failure(errorCode: CustomAcpAgentIconPickFailureCode): CustomAcpAgentIconPickResult {
  return { ok: false, error: CUSTOM_ACP_AGENT_ICON_PICK_FAILURE_COPY[errorCode], errorCode }
}

/** Picks an agent icon image and returns it as a data URL, which settings store and any client can show. */
export function registerShellAgentIconPickHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('shell:pickAgentIconImage', async (event): Promise<CustomAcpAgentIconPickResult> => {
    const result = await showSingleFlightOpenDialog(
      {
        properties: ['openFile'],
        filters: [
          {
            name: translateMain('native.dialog.images', 'Images'),
            extensions: Object.keys(CUSTOM_ACP_AGENT_ICON_MIME_TYPES).map((ext) => ext.slice(1))
          }
        ]
      },
      BrowserWindow.fromWebContents(event.sender)
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const filePath = result.filePaths[0]
    const mimeType = CUSTOM_ACP_AGENT_ICON_MIME_TYPES[extname(filePath).toLowerCase()]
    if (!mimeType) {
      return failure('unsupported')
    }
    if ((await stat(filePath)).size > CUSTOM_ACP_AGENT_ICON_MAX_BYTES) {
      return failure('tooLarge')
    }
    const buffer = await readFile(filePath)
    // The file can grow between the stat and the read; the stat only spares reading a huge one.
    if (buffer.byteLength > CUSTOM_ACP_AGENT_ICON_MAX_BYTES) {
      return failure('tooLarge')
    }
    return {
      dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
      fileName: basename(filePath)
    }
  })
}
