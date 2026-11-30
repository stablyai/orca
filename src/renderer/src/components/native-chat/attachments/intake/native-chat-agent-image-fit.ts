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
    const canvas = document.createElement('canvas')
    try {
      return await encodeAgentImageWithinLimit(
        { width: image.naturalWidth, height: image.naturalHeight },
        ({ width, height }) => {
          canvas.width = width
          canvas.height = height
          const context = canvas.getContext('2d')
          if (!context) {
            throw new Error('Could not prepare image')
          }
          context.imageSmoothingQuality = 'high'
          context.drawImage(image, 0, 0, width, height)
          return new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(
              (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode image'))),
              mime,
              0.85
            )
          })
        },
        (blob) => blob.size
      )
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
