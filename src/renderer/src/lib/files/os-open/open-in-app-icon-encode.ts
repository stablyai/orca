import {
  OPEN_IN_APP_ICON_MAX_EDGE_PX,
  sanitizeOpenInAppIconDataUrl
} from '../../../../../shared/editor/launch/open-in-applications'
import { hasValidOpenInAppIconHeaderForMime } from '../../../../../shared/editor/launch/open-in-app-icon-pick'
import { isRasterImagePreviewDimensions } from '../../../../../shared/file-preview/raster-image-preview-limits'

function copyBytesToBlob(bytes: Uint8Array, mimeType: string): Blob {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy], { type: mimeType })
}

export async function encodeBrowserImageBytesToOpenInIconPng(
  bytes: Uint8Array,
  mimeType: string
): Promise<string | null> {
  // Validate format signature and header dimensions before browser image decoding runs.
  if (!hasValidOpenInAppIconHeaderForMime(bytes, mimeType)) {
    return null
  }

  const objectUrl = URL.createObjectURL(copyBytesToBlob(bytes, mimeType))
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('undecodable'))
      element.src = objectUrl
    })
    const dimensions = { width: image.naturalWidth, height: image.naturalHeight }
    if (!isRasterImagePreviewDimensions(dimensions)) {
      return null
    }
    const scale = Math.min(
      1,
      OPEN_IN_APP_ICON_MAX_EDGE_PX / Math.max(dimensions.width, dimensions.height)
    )
    const width = Math.max(1, Math.round(dimensions.width * scale))
    const height = Math.max(1, Math.round(dimensions.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    try {
      const context = canvas.getContext('2d')
      if (!context) {
        return null
      }
      context.drawImage(image, 0, 0, width, height)
      return sanitizeOpenInAppIconDataUrl(canvas.toDataURL('image/png')) ?? null
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
