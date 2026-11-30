import { encodeCanvasImageBlob } from '@/lib/clipboard/images/image-blob-png'
import {
  agentImageNeedsFitting,
  encodeAgentImageWithinLimit
} from '../../../../../../shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../../../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../../../../../shared/file-preview/raster-image-dimensions'

const MAX_DECODE_PIXELS = 64 * 1024 * 1024

/** Fit only images that need it, retaining alpha for formats that can have it. */
export async function fitNativeChatAgentImage(
  source: Uint8Array<ArrayBuffer>
): Promise<Blob | null> {
  const signature = detectImageFileSignature(source)
  const dimensions = readRasterImageDimensions(source)
  if (
    !signature ||
    !dimensions ||
    dimensions.width * dimensions.height > MAX_DECODE_PIXELS ||
    !agentImageNeedsFitting(source.byteLength, dimensions)
  ) {
    return null
  }
  const url = URL.createObjectURL(new Blob([source], { type: signature.mimeType }))
  const image = new Image()
  image.src = url
  try {
    try {
      await image.decode()
    } catch {
      return null
    }
    const mime = signature.extension === 'jpg' ? 'image/jpeg' : 'image/png'
    return await encodeAgentImageWithinLimit(
      { width: image.naturalWidth, height: image.naturalHeight },
      (size) => encodeCanvasImageBlob(image, size, mime, 0.85),
      (blob) => blob.size
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}
