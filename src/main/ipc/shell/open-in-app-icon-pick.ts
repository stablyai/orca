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
  openInAppIconPickFailure,
  type OpenInAppIconPickResult
} from '../../../shared/editor/launch/open-in-app-icon-pick'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { isRasterImagePreviewDimensions } from '../../../shared/file-preview/raster-image-preview-limits'
import { encodeRepoIconPng } from '../../host/electron-repo-icon-png'
import { translateMain } from '../../i18n/main-i18n'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'

export const OPEN_IN_APP_ICON_FILE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'ico'] as const

function hasBytesAt(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset < 0 || offset + expected.length > bytes.byteLength) {
    return false
  }
  return expected.every((byte, index) => bytes[offset + index] === byte)
}

function hasAsciiAt(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (offset < 0 || offset + expected.length > bytes.byteLength) {
    return false
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[offset + index] !== expected.charCodeAt(index)) {
      return false
    }
  }
  return true
}

const isPngBytes = (bytes: Uint8Array): boolean =>
  hasBytesAt(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const isJpegBytes = (bytes: Uint8Array): boolean => hasBytesAt(bytes, 0, [0xff, 0xd8])

const isWebpBytes = (bytes: Uint8Array): boolean =>
  hasAsciiAt(bytes, 0, 'RIFF') && hasAsciiAt(bytes, 8, 'WEBP')

const isIcoBytes = (bytes: Uint8Array): boolean => hasBytesAt(bytes, 0, [0x00, 0x00, 0x01, 0x00])

const MAGIC_BYTE_VALIDATORS: Record<string, (bytes: Uint8Array) => boolean> = {
  png: isPngBytes,
  jpg: isJpegBytes,
  jpeg: isJpegBytes,
  webp: isWebpBytes,
  ico: isIcoBytes
}

function normalizeExtension(extension: string): string {
  return extension.trim().replace(/^\./, '').toLowerCase()
}

export function encodeOpenInAppIconBytes(
  bytes: Uint8Array,
  extension: string,
  fileName: string,
  encodePng: (bytes: Uint8Array, maxEdge: number) => Uint8Array | null = encodeRepoIconPng
): OpenInAppIconPickResult {
  if (bytes.byteLength > OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES) {
    return openInAppIconPickFailure('tooLarge')
  }

  const normalizedExtension = normalizeExtension(extension)
  const validateMagicBytes = Object.hasOwn(MAGIC_BYTE_VALIDATORS, normalizedExtension)
    ? MAGIC_BYTE_VALIDATORS[normalizedExtension]
    : undefined
  if (!validateMagicBytes?.(bytes)) {
    return openInAppIconPickFailure('unsupportedFormat')
  }

  // Validate header dimensions before native decoding to reject malformed or bomb payloads.
  const dimensions = readRasterImageDimensions(bytes)
  if (!dimensions || !isRasterImagePreviewDimensions(dimensions)) {
    return openInAppIconPickFailure('undecodable')
  }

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

  const extension = normalizeExtension(extname(filePath))
  if (!Object.hasOwn(MAGIC_BYTE_VALIDATORS, extension)) {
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
