import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { PanZoomSize } from '../../../../../shared/document-preview/pan-zoom-view'
import { renderImagePngDataUrl } from './image-png-export'
import { PREVIEW_RANGE_READ_MAX_BYTES } from '../../../../../shared/file-preview/preview-range-read-limit'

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
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?)$/i

function safeBaseName(title: string): string {
  return title.replace(/[/\\:*?"<>|]+/g, '-').trim() || 'image'
}

/** The viewer's title as a file name, with an extension that matches the image's type. */
function imageDownloadFileName(title: string, type: string): string {
  const base = safeBaseName(title)
  const extension = EXTENSION_BY_TYPE[type.split(';', 1)[0]]
  const current = IMAGE_EXTENSION.exec(base)?.[1].toLowerCase().replace('jpeg', 'jpg')
  if (!extension || current === extension) {
    return base
  }
  return `${base.replace(IMAGE_EXTENSION, '')}.${extension}`
}

// orca-media has no fetch support; main reads it only for the renderer that minted the URL.
async function readPreviewImageBlob(src: string): Promise<Blob> {
  const pieces: Uint8Array<ArrayBuffer>[] = []
  for (let offset = 0; ;) {
    const piece = await window.api.fs.readPreviewRange({
      url: src,
      offset,
      length: PREVIEW_RANGE_READ_MAX_BYTES
    })
    pieces.push(new Uint8Array(piece))
    offset += piece.byteLength
    if (piece.byteLength < PREVIEW_RANGE_READ_MAX_BYTES) {
      return new Blob(pieces)
    }
  }
}

/** The original bytes, or null when the renderer may not read them (e.g. no CORS headers). */
async function fetchImageBlob(src: string): Promise<Blob | null> {
  if (src.startsWith('orca-media:')) {
    // A revoked grant can still be on screen; the PNG fallback saves what is shown.
    return readPreviewImageBlob(src).catch(() => null)
  }
  let response: Response
  try {
    response = await fetch(src)
  } catch {
    return null
  }
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`.trim())
  }
  return response.blob()
}

function saveAs(href: string, fileName: string): void {
  const link = document.createElement('a')
  link.href = href
  link.download = fileName
  link.click()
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
    if (blob) {
      const url = URL.createObjectURL(blob)
      saveAs(url, imageDownloadFileName(title, blob.type))
      // The download has its own copy of the bytes once started.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return
    }
    const downloadUrl = window.api.shell.downloadUrl
    if (/^https?:/i.test(src) && downloadUrl) {
      // A server without CORS headers still displays; main downloads it without them.
      await downloadUrl(src)
      return
    }
    // Other sources fetch can't read save the same PNG that Copy makes.
    const png = await renderImagePngDataUrl(src, size, background ?? null, false)
    saveAs(png, imageDownloadFileName(title, 'image/png'))
  } catch (error) {
    toast.error(
      translate(
        'auto.components.editor.PanZoomImageDialog.downloadFailed',
        'Could not download the image'
      ),
      { description: error instanceof Error ? error.message : undefined }
    )
  }
}
