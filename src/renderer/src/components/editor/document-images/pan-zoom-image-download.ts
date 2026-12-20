import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { PanZoomSize } from '../../../../../shared/document-preview/pan-zoom-view'
import { renderImagePngDataUrl } from './image-png-export'
import {
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_RANGE_READ_MAX_BYTES
} from '../../../../../shared/file-preview/preview-range-read-limit'
import {
  IMAGE_FILE_NAME_EXTENSION,
  detectBrowserImageMimeType,
  startsWithSvgRoot
} from '../../../../../shared/file-content/image-file-signature'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

const EXTENSION_BY_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico'
}

function safeBaseName(title: string): string {
  return title.replace(/[/\\:*?"<>|]+/g, '-').trim() || 'image'
}

/** The viewer's title as a file name, with an extension that matches the image's type. */
function imageDownloadFileName(title: string, type: string): string {
  const base = safeBaseName(title)
  const extension = EXTENSION_BY_TYPE[type.split(';', 1)[0]]
  const current = IMAGE_FILE_NAME_EXTENSION.exec(base)?.[1].toLowerCase().replace('jpeg', 'jpg')
  if (!extension || current === extension) {
    return base
  }
  return `${base.replace(IMAGE_FILE_NAME_EXTENSION, '')}.${extension}`
}

// ICONDIR: reserved 0, type 1 (icon), then a non-zero image count.
function isIcoBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0 &&
    bytes[1] === 0 &&
    bytes[2] === 1 &&
    bytes[3] === 0 &&
    (bytes[4] !== 0 || bytes[5] !== 0)
  )
}

function sniffedImageType(bytes: Uint8Array): string {
  const type = detectBrowserImageMimeType(bytes) ?? (isIcoBytes(bytes) ? 'image/x-icon' : '')
  // An SVG's prolog can outrun the shared 4 KiB sniff; its whole first range is already here.
  return type || (startsWithSvgRoot(bytes, bytes.byteLength) ? 'image/svg+xml' : '')
}

// Counted as it streams, since a missing or wrong Content-Length must not let it fill memory; null
// once past the limit, read no further.
async function readBoundedBlob(response: Response): Promise<Blob | null> {
  if (Number(response.headers.get('content-length')) > PREVIEW_IMAGE_MAX_BYTES) {
    void response.body?.cancel()
    return null
  }
  const reader = response.body?.getReader()
  const pieces: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
    total += read.value.byteLength
    if (total > PREVIEW_IMAGE_MAX_BYTES) {
      void reader?.cancel()
      return null
    }
    pieces.push(read.value)
  }
  return new Blob(pieces)
}

// orca-media has no fetch support; main reads it only for the renderer that minted the URL.
async function readPreviewImageBlob(src: string): Promise<Blob> {
  const pieces: Uint8Array<ArrayBuffer>[] = []
  let version: string | undefined
  for (let offset = 0; ;) {
    // Every range is of the version the first one read, so a file replaced mid-save can't tear it.
    const length = Math.min(PREVIEW_RANGE_READ_MAX_BYTES, PREVIEW_IMAGE_MAX_BYTES + 1 - offset)
    const piece = await window.api.fs.readPreviewRange({
      url: src,
      offset,
      length,
      version,
      pin: true
    })
    version = piece.version
    pieces.push(new Uint8Array(piece.bytes))
    offset += piece.bytes.byteLength
    if (offset > PREVIEW_IMAGE_MAX_BYTES) {
      throw new Error('Image is too large to save.')
    }
    if (piece.bytes.byteLength < length) {
      // The grant's type comes from the file name; the name's extension follows the bytes instead.
      const type = sniffedImageType(pieces[0])
      if (!type) {
        throw new Error('The file is not an image this viewer can save.')
      }
      return new Blob(pieces, { type })
    }
  }
}

/** The original bytes; null saves the PNG of what is shown, 'unreadable' a web image without CORS. */
async function fetchImageBlob(src: string): Promise<Blob | 'unreadable' | null> {
  if (src.startsWith('orca-media:')) {
    // No PNG fallback: orca-media has no CORS, so a canvas drawn from it can't be read back.
    return readPreviewImageBlob(src)
  }
  let response: Response
  try {
    response = await fetch(src)
  } catch {
    return /^https?:/i.test(src) ? 'unreadable' : null
  }
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`.trim())
  }
  const blob = await readBoundedBlob(response)
  // Too large to keep whole: save the PNG of what is shown instead.
  if (!blob) {
    return null
  }
  const type = sniffedImageType(
    new Uint8Array(await blob.slice(0, PREVIEW_RANGE_READ_MAX_BYTES).arrayBuffer())
  )
  // A server can answer the save with non-image bytes; then the PNG render reloads the URL, failing if it can't.
  return type ? new Blob([blob], { type }) : null
}

function saveAs(href: string, fileName: string): void {
  const link = document.createElement('a')
  link.href = href
  link.download = fileName
  link.click()
}

function downloadFailedToast(description: string | undefined, openUrl?: string): void {
  toast.error(
    translate(
      'auto.components.editor.PanZoomImageDialog.downloadFailed',
      'Could not download the image'
    ),
    {
      description,
      // The toast's button is a fresh user gesture, so the browser lets it open a tab.
      action: openUrl
        ? {
            label: translate('auto.components.editor.PanZoomImageDialog.openImage', 'Open image'),
            onClick: () => openAppHttpLink(openUrl, { destination: 'system' })
          }
        : undefined
    }
  )
}

/** Saves the shown image as a file; the browser (or Electron's save dialog) picks where. */
export async function downloadImage(
  src: string,
  title: string,
  size: PanZoomSize,
  background: string | undefined
): Promise<void> {
  try {
    const blob = await fetchImageBlob(src)
    if (blob instanceof Blob) {
      const url = URL.createObjectURL(blob)
      saveAs(url, imageDownloadFileName(title, blob.type))
      // The download has its own copy of the bytes once started.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return
    }
    if (blob === 'unreadable') {
      // The web client's missing desktop methods are callable no-op proxies, so test the host.
      if (isWebClientLocation()) {
        // A browser can't read or download a cross-origin image without CORS; the user opens it to save it.
        downloadFailedToast(
          translate(
            'auto.components.editor.PanZoomImageDialog.downloadBlocked',
            'The server does not let this page download the image.'
          ),
          src
        )
        return
      }
      if (window.api.shell.downloadUrl) {
        // A server without CORS headers still displays; main downloads it without them.
        await window.api.shell.downloadUrl(src, safeBaseName(title))
        return
      }
    }
    // Other sources fetch can't read save the PNG Copy makes, scaled down rather than refused when too large.
    const png = await renderImagePngDataUrl(src, size, background ?? null, 'save')
    saveAs(png, imageDownloadFileName(title, 'image/png'))
  } catch (error) {
    downloadFailedToast(error instanceof Error ? error.message : undefined)
  }
}
