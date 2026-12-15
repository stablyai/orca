import { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import {
  OPEN_IN_APP_ICON_MAX_EDGE_PX,
  OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES,
  sanitizeOpenInAppIconDataUrl
} from '../../../shared/editor/launch/open-in-applications'
import {
  OPEN_IN_APP_ICON_FILE_EXTENSIONS,
  normalizeOpenInAppIconExtension,
  openInAppIconPickFailure,
  validateOpenInAppIconHeader,
  type OpenInAppIconPickResult
} from '../../../shared/editor/launch/open-in-app-icon-pick'
import { encodeRepoIconPng } from '../../host/electron-repo-icon-png'
import { translateMain } from '../../i18n/main-i18n'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'

export { OPEN_IN_APP_ICON_FILE_EXTENSIONS }

export function encodeOpenInAppIconBytes(
  bytes: Uint8Array,
  extension: string,
  fileName: string,
  encodePng: (bytes: Uint8Array, maxEdge: number) => Uint8Array | null = encodeRepoIconPng
): OpenInAppIconPickResult {
  const headerFailure = validateOpenInAppIconHeader(bytes, extension)
  if (headerFailure) {
    return headerFailure
  }

  const normalizedExtension = normalizeOpenInAppIconExtension(extension)
  const png = encodePng(bytes, OPEN_IN_APP_ICON_MAX_EDGE_PX)
  if (!png) {
    // Electron nativeImage lacks WebP decoding; validated WebP bytes are rasterized in the renderer canvas.
    if (normalizedExtension === 'webp') {
      return {
        pendingImage: { bytes: Uint8Array.from(bytes), mimeType: 'image/webp' },
        fileName
      }
    }
    return openInAppIconPickFailure('undecodable')
  }

  const dataUrl = sanitizeOpenInAppIconDataUrl(
    `data:image/png;base64,${Buffer.from(png).toString('base64')}`
  )
  return dataUrl ? { dataUrl, fileName } : openInAppIconPickFailure('undecodable')
}

export async function pickOpenInAppIconImage(
  parentWindow: BrowserWindow | null
): Promise<OpenInAppIconPickResult> {
  const result = await showSingleFlightOpenDialog(
    {
      title: translateMain('native.dialog.pickOpenInAppIcon', 'Choose app icon'),
      properties: ['openFile'],
      filters: [
        {
          name: translateMain('native.dialog.openInAppIconImages', 'App icon images'),
          extensions: [...OPEN_IN_APP_ICON_FILE_EXTENSIONS]
        }
      ]
    },
    parentWindow
  )
  const filePath = result.filePaths[0]
  if (result.canceled || !filePath) {
    return null
  }

  const extension = normalizeOpenInAppIconExtension(extname(filePath))
  if (!extension) {
    return openInAppIconPickFailure('unsupportedFormat')
  }

  const stats = await stat(filePath).catch(() => null)
  if (!stats?.isFile()) {
    return openInAppIconPickFailure('undecodable')
  }
  if (stats.size > OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES) {
    return openInAppIconPickFailure('tooLarge')
  }

  const bytes = await readFile(filePath).catch(() => null)
  if (!bytes) {
    return openInAppIconPickFailure('undecodable')
  }

  return encodeOpenInAppIconBytes(bytes, extension, basename(filePath))
}

export function registerShellOpenInAppIconHandler(ipc: IpcHandleRegistrar): void {
  ipc.handle('shell:pickOpenInAppIcon', (event): Promise<OpenInAppIconPickResult> =>
    pickOpenInAppIconImage(BrowserWindow.fromWebContents(event.sender))
  )
}
