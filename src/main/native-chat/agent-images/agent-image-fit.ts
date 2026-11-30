import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { Animation, Image } from 'imagescript'
import {
  AGENT_IMAGE_MAX_LONG_EDGE,
  clipboardImageSizeWithinEdge,
  agentImageNeedsFitting,
  encodeAgentImageWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import {
  detectImageFileSignature,
  preserveAnimatedImage
} from '../../../shared/file-content/image-file-signature'

/** Worker-only: keep decoding, scaling and compression off the host event loop. */
export async function fitAgentImageBytes(buffer: Uint8Array): Promise<Uint8Array | null> {
  const signature = detectImageFileSignature(buffer)
  const dimensions = readRasterImageDimensions(buffer)
  if (
    !signature ||
    preserveAnimatedImage(buffer, signature.extension) ||
    (dimensions && !agentImageNeedsFitting(buffer.byteLength, dimensions))
  ) {
    return null
  }
  const jpeg = signature.extension === 'jpg'
  const options = { maxPixels: 64 * 1024 * 1024, threads: 1, gainMap: false }
  let image: Image | undefined
  try {
    image =
      signature.extension === 'webp'
        ? (await Animation.decode(buffer, { ...options, onlyFirstFrame: true })).frames[0]
        : await Image.decode(buffer, options)
  } catch {
    // Keep formats and large sources the provider can still read, as mobile does on decode failure.
    return null
  }
  if (!image) {
    return null
  }
  if (!agentImageNeedsFitting(buffer.byteLength, image)) {
    return null
  }
  const target = clipboardImageSizeWithinEdge(image, AGENT_IMAGE_MAX_LONG_EDGE)
  if (image.width !== target.width || image.height !== target.height) {
    image.resize(target)
  }
  const decoded = image
  return encodeAgentImageWithinLimit(
    decoded,
    (size) => {
      if (decoded.width !== size.width || decoded.height !== size.height) {
        decoded.resize(size)
      }
      return jpeg ? decoded.encodeJPEG({ quality: 85, gainMap: false }) : decoded.encodePNG()
    },
    (bytes) => bytes.byteLength
  )
}
