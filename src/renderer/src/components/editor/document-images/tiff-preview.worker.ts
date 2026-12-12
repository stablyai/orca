import {
  MAX_RASTER_IMAGE_PREVIEW_DIMENSION_PX,
  MAX_RASTER_IMAGE_PREVIEW_PIXELS
} from '../../../../../shared/file-preview/raster-image-preview-limits'
import { decodeBase64Bytes } from '../../../lib/base64-bytes'
import { decodeTiffFirstPage } from '../../../lib/tiff-canvas-decode'

export type TiffPreviewResponse = { ok: true; png: ArrayBuffer } | { ok: false }

// Why: the base64 decodes here so a 50MB file never blocks the main thread.
self.onmessage = ({ data }: MessageEvent<string>): void => {
  new Promise<OffscreenCanvas>((resolve) =>
    resolve(
      decodeTiffFirstPage(
        decodeBase64Bytes(data).buffer,
        MAX_RASTER_IMAGE_PREVIEW_PIXELS,
        MAX_RASTER_IMAGE_PREVIEW_DIMENSION_PX
      )
    )
  )
    .then((canvas) => canvas.convertToBlob({ type: 'image/png' }))
    .then((blob) => blob.arrayBuffer())
    .then(
      (png) =>
        self.postMessage({ ok: true, png } satisfies TiffPreviewResponse, { transfer: [png] }),
      () => self.postMessage({ ok: false } satisfies TiffPreviewResponse)
    )
}
