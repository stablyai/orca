import {
  encodeQrPngDataUrl,
  resolveQrImageGeometry,
  type QrImageOptions,
  type QrMatrix
} from '#shared/qr/qr'

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,'

/** Renders a QR matrix to a PNG data URL via browser canvas, falling back to 1-bit PNG encoding. */
export function renderQrBrowserPngDataUrl(matrix: QrMatrix, options: QrImageOptions): string {
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (ctx) {
        const { margin, scale, pixelSize } = resolveQrImageGeometry(matrix.size, options)
        canvas.width = pixelSize
        canvas.height = pixelSize
        const image = ctx.createImageData(pixelSize, pixelSize)
        const data = image.data
        data.fill(0xff)
        const scaledMargin = margin * scale
        const dataEnd = pixelSize - scaledMargin
        const { size, modules } = matrix
        const xStart = Math.ceil(scaledMargin)
        for (let y = Math.ceil(scaledMargin); y < dataEnd; y++) {
          const sy = Math.floor((y - scaledMargin) / scale)
          if (sy < 0 || sy >= size) {
            continue
          }
          const modRow = sy * size
          const dstRow = y * pixelSize
          for (let x = xStart; x < dataEnd; x++) {
            const sx = Math.floor((x - scaledMargin) / scale)
            if (sx >= 0 && sx < size && modules[modRow + sx] === 1) {
              const p = (dstRow + x) * 4
              data[p] = 0
              data[p + 1] = 0
              data[p + 2] = 0
            }
          }
        }
        ctx.putImageData(image, 0, 0)
        const url = canvas.toDataURL('image/png')
        if (url.startsWith(PNG_DATA_URL_PREFIX) && url.length > PNG_DATA_URL_PREFIX.length) {
          return url
        }
      }
    } catch {
      // Fall through to pure-TS 1-bit PNG encoding.
    }
  }
  return encodeQrPngDataUrl(matrix, options)
}
