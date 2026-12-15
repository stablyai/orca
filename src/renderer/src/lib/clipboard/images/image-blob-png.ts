import { abortSignalReason } from '../../../../../shared/concurrency/abort-signal-reason'
import {
  CLIPBOARD_IMAGE_MAX_PIXELS,
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit,
  encodeClipboardImageWithinLimit,
  type ClipboardImageDimensions
} from '../../../../../shared/clipboard/clipboard-image'

export function blobToBase64(blob: Blob, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortSignalReason(signal))
      return
    }
    const reader = new FileReader()
    const finish = (complete: () => void) => {
      signal?.removeEventListener('abort', onAbort)
      reader.onload = reader.onerror = reader.onabort = null
      complete()
    }
    const rejectAbort = () =>
      finish(() =>
        reject(
          signal ? abortSignalReason(signal) : new DOMException('Image read aborted', 'AbortError')
        )
      )
    const onAbort = () => {
      reader.abort()
      rejectAbort()
    }
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const commaIndex = result.indexOf(',')
      finish(() => resolve(commaIndex === -1 ? result : result.slice(commaIndex + 1)))
    }
    reader.onerror = () =>
      finish(() => reject(reader.error ?? new Error('Failed to read clipboard image')))
    reader.onabort = rejectAbort
    signal?.addEventListener('abort', onAbort, { once: true })
    reader.readAsDataURL(blob)
  })
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

// Why: a file's type comes from its extension, so a WebP named .png must still be converted.
async function hasPngSignature(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, PNG_SIGNATURE.length).arrayBuffer())
  return PNG_SIGNATURE.every((byte, index) => head[index] === byte)
}

async function encodeImagePng(
  image: HTMLImageElement,
  { height, width }: ClipboardImageDimensions
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Clipboard image could not be decoded')
    }
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, width, height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((png) => {
        if (png) {
          resolve(png)
        } else {
          reject(new Error('Clipboard image could not be encoded as PNG'))
        }
      }, 'image/png')
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

// Pastes shrink to fit the save limit; copies keep full size and fail instead of silently degrading.
export async function convertImageBlobToPng(
  blob: Blob,
  { downscaleToFit = false, maxEdge }: { downscaleToFit?: boolean; maxEdge?: number } = {}
): Promise<Blob> {
  assertClipboardImageByteLengthWithinLimit(blob.size)
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const width = image.naturalWidth
    const height = image.naturalHeight
    if (maxEdge !== undefined && (!Number.isFinite(maxEdge) || maxEdge <= 0)) {
      throw new Error('Clipboard image could not be decoded')
    }
    const scale = maxEdge === undefined ? 1 : Math.min(1, maxEdge / Math.max(width, height))
    const size =
      maxEdge === undefined
        ? { width, height }
        : {
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale))
          }
    const pastedOverPixelCap = downscaleToFit && width * height > CLIPBOARD_IMAGE_MAX_PIXELS
    // Why: re-encoding a PNG costs time and can grow it past the clipboard size limit.
    if (maxEdge === undefined && !pastedOverPixelCap && (await hasPngSignature(blob))) {
      assertClipboardImageDimensionsWithinLimit({ width, height })
      return blob
    }
    if (!downscaleToFit) {
      assertClipboardImageDimensionsWithinLimit({ width, height })
      const png = await encodeImagePng(image, size)
      assertClipboardImageByteLengthWithinLimit(png.size)
      return png
    }
    return await encodeClipboardImageWithinLimit(
      size,
      (size) => encodeImagePng(image, size),
      (png) => png.size
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}
