import { encodeCanvasImageBlob } from '@/lib/clipboard/images/image-blob-png'
import {
  CLIPBOARD_IMAGE_MAX_PIXELS,
  agentImageNeedsFitting,
  encodeAgentImageWithinLimit
} from '../../../../../../shared/clipboard/clipboard-image'
import {
  detectImageFileSignature,
  preserveAnimatedImage
} from '../../../../../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../../../../../shared/file-preview/raster-image-dimensions'

/** Fit only images that need it, retaining alpha for formats that can have it. */
export async function fitNativeChatAgentImage(
  source: Uint8Array<ArrayBuffer>,
  ensureCurrent: () => void
): Promise<Blob | null> {
  const signature = detectImageFileSignature(source)
  const dimensions = readRasterImageDimensions(source)
  if (
    !signature ||
    preserveAnimatedImage(source, signature.extension, 4096) ||
    !dimensions ||
    dimensions.width * dimensions.height > CLIPBOARD_IMAGE_MAX_PIXELS ||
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
    ensureCurrent()
    const mime = signature.extension === 'jpg' ? 'image/jpeg' : 'image/png'
    return await encodeAgentImageWithinLimit(
      { width: image.naturalWidth, height: image.naturalHeight },
      (size) => {
        ensureCurrent()
        return encodeCanvasImageBlob(image, size, mime, 0.85)
      },
      (blob) => blob.size
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}
