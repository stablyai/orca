import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { PreloadApi } from '../../../../../preload/api-types'

type BrowserWritable = {
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>
  close: () => Promise<void>
  abort: () => Promise<void>
}

type SaveFilePicker = (options: {
  suggestedName: string
}) => Promise<{ name: string; createWritable: () => Promise<BrowserWritable> }>

type BrowserDownload =
  | { kind: 'stream'; name: string; writable: BrowserWritable }
  | { kind: 'blob'; name: string; parts: Uint8Array<ArrayBuffer>[]; bufferedBytes: number }

type WebDownloadMethods = Pick<
  NonNullable<PreloadApi['fs']>,
  | 'saveDownloadedFile'
  | 'startDownloadedFile'
  | 'appendDownloadedFileChunk'
  | 'finishDownloadedFile'
  | 'cancelDownloadedFile'
>

const BLOB_URL_LIFETIME_MS = 30_000
// Without the save picker the whole file sits in tab memory until the browser takes it.
export const BLOB_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024

/** Hands bytes to the browser's own download manager under `name`. */
export function triggerBrowserDownload(name: string, parts: BlobPart[]): void {
  const url = URL.createObjectURL(new Blob(parts))
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_LIFETIME_MS)
  }
}

function hasSaveFilePicker(scope: object): scope is { showSaveFilePicker: SaveFilePicker } {
  return typeof Reflect.get(scope, 'showSaveFilePicker') === 'function'
}

async function openBrowserDownload(name: string): Promise<BrowserDownload | null> {
  if (!hasSaveFilePicker(globalThis)) {
    return { kind: 'blob', name, parts: [], bufferedBytes: 0 }
  }
  let handle: Awaited<ReturnType<SaveFilePicker>>
  try {
    handle = await globalThis.showSaveFilePicker({ suggestedName: name })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return null
    }
    // The picker needs a recent user gesture, which a slow host round trip can outlive.
    return { kind: 'blob', name, parts: [], bufferedBytes: 0 }
  }
  // Once a destination is picked, failing to open it must surface rather than save elsewhere.
  return { kind: 'stream', name: handle.name, writable: await handle.createWritable() }
}

/** Saves through the File System Access picker where the browser has one, else as a plain download. */
export function createWebDownloadMethods(): WebDownloadMethods {
  const downloads = new Map<string, BrowserDownload>()

  const take = (transferId: string): BrowserDownload => {
    const download = downloads.get(transferId)
    if (!download) {
      throw new Error('Download is no longer in progress')
    }
    return download
  }

  return {
    saveDownloadedFile: async ({ suggestedName, content, encoding }) => {
      const bytes =
        encoding === 'base64' ? decodeBase64Bytes(content) : new TextEncoder().encode(content)
      const download = await openBrowserDownload(suggestedName)
      if (!download) {
        return { canceled: true }
      }
      if (download.kind === 'blob') {
        triggerBrowserDownload(download.name, [bytes])
        return { canceled: false, destinationPath: download.name }
      }
      try {
        await download.writable.write(bytes)
        await download.writable.close()
      } catch (error) {
        await download.writable.abort().catch(() => {})
        throw error
      }
      return { canceled: false, destinationPath: download.name }
    },
    startDownloadedFile: async ({ suggestedName }) => {
      const download = await openBrowserDownload(suggestedName)
      if (!download) {
        return { canceled: true }
      }
      const transferId = createNonSecureContextUuid()
      downloads.set(transferId, download)
      return { canceled: false, transferId, destinationPath: download.name }
    },
    appendDownloadedFileChunk: async ({ transferId, contentBase64 }) => {
      const download = take(transferId)
      const bytes = decodeBase64Bytes(contentBase64)
      if (download.kind === 'stream') {
        await download.writable.write(bytes)
      } else {
        download.bufferedBytes += bytes.byteLength
        if (download.bufferedBytes > BLOB_DOWNLOAD_MAX_BYTES) {
          downloads.delete(transferId)
          throw new Error(
            `'${download.name}' is too large to download without the browser's save dialog; use a Chromium-based browser`
          )
        }
        download.parts.push(bytes)
      }
      return { ok: true }
    },
    finishDownloadedFile: async ({ transferId }) => {
      const download = take(transferId)
      downloads.delete(transferId)
      if (download.kind === 'stream') {
        await download.writable.close()
      } else {
        triggerBrowserDownload(download.name, download.parts)
      }
      return { canceled: false, destinationPath: download.name }
    },
    cancelDownloadedFile: async ({ transferId }) => {
      const download = downloads.get(transferId)
      downloads.delete(transferId)
      if (download?.kind === 'stream') {
        await download.writable.abort().catch(() => {})
      }
      return { ok: true }
    }
  }
}
