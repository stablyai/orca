import type { PDFDataRangeTransport } from 'pdfjs-dist'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../../shared/file-content/file-range-read'

// Cap per-page backing store at 64 MiB (16M RGBA pixels, >4096x4096) instead of pdf.js's 134 MiB default.
export const PDF_MAX_CANVAS_PIXELS = 16_777_216

export function buildPdfJsDocumentOptions(
  source: { data: Uint8Array } | { range: PDFDataRangeTransport },
  baseUrl: string
) {
  return {
    ...source,
    // One readChunk-sized range per request instead of pdf.js's 64 KiB default; disable background full-file prefetch over IPC/SSH.
    ...('range' in source
      ? {
          rangeChunkSize: MAX_FILE_RANGE_READ_BYTES,
          disableAutoFetch: true,
          disableStream: true
        }
      : {}),
    canvasMaxAreaInBytes: PDF_MAX_CANVAS_PIXELS * 4,
    enableHWA: true,
    cMapUrl: new URL('cmaps/', baseUrl).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', baseUrl).href,
    wasmUrl: new URL('wasm/', baseUrl).href
  }
}
