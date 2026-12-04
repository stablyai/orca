import UTIF from 'utif2'
import jpeg from 'jpeg-js'
import {
  AGENT_IMAGE_MAX_LONG_EDGE,
  CLIPBOARD_IMAGE_MAX_PIXELS,
  clipboardImageSizeWithinEdge
} from '../../../shared/clipboard/clipboard-image'

const JPEG_QUALITY = 85

/** Area-average downscale onto white, since JPEG has no alpha. */
function fitRgbaOnWhite(
  rgba: Uint8Array,
  width: number,
  height: number,
  target: { width: number; height: number }
): Uint8Array {
  const out = new Uint8Array(target.width * target.height * 4)
  for (let y = 0; y < target.height; y += 1) {
    const y0 = Math.floor((y * height) / target.height)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / target.height))
    for (let x = 0; x < target.width; x += 1) {
      const x0 = Math.floor((x * width) / target.width)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / target.width))
      let r = 0
      let g = 0
      let b = 0
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const at = (sy * width + sx) * 4
          const alpha = rgba[at + 3] / 255
          r += rgba[at] * alpha + 255 * (1 - alpha)
          g += rgba[at + 1] * alpha + 255 * (1 - alpha)
          b += rgba[at + 2] * alpha + 255 * (1 - alpha)
        }
      }
      const count = (y1 - y0) * (x1 - x0)
      const to = (y * target.width + x) * 4
      out[to] = r / count
      out[to + 1] = g / count
      out[to + 2] = b / count
      out[to + 3] = 255
    }
  }
  return out
}

/** First page of a TIFF as a JPEG no longer than the agent image edge; never upscaled. */
export function tiffToJpeg(bytes: Uint8Array): Uint8Array {
  // A whole-file read owns its buffer; copy only a view into a shared one.
  const buffer =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const [page] = UTIF.decode(buffer as ArrayBuffer)
  const width = Number(page?.t256?.[0])
  const height = Number(page?.t257?.[0])
  if (!(width > 0 && height > 0) || width * height > CLIPBOARD_IMAGE_MAX_PIXELS) {
    throw new Error('TIFF image is empty or too large')
  }
  UTIF.decodeImage(buffer as ArrayBuffer, page)
  const rgba = UTIF.toRGBA8(page)
  if (rgba.length < width * height * 4) {
    throw new Error('TIFF image data is incomplete')
  }
  const target = clipboardImageSizeWithinEdge({ width, height }, AGENT_IMAGE_MAX_LONG_EDGE)
  const data = fitRgbaOnWhite(rgba, width, height, target)
  return jpeg.encode({ data, ...target }, JPEG_QUALITY).data
}
