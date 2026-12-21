// Streams oversized static PNGs into tile-sized thumbnails off Electron main and orcad's event loop.
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import { streamDownscaleOversizedPng } from './oversized-png-thumbnail-codec'
import type {
  OversizedPngThumbnailWorkerRequest,
  OversizedPngThumbnailWorkerResponse
} from './oversized-png-thumbnail-worker-protocol'

installWorkerSendLedger('orca-oversized-png-thumbnail')

if (!parentPort) {
  throw new Error('Oversized PNG thumbnail worker requires a parent port.')
}
const port = parentPort

port.on('message', (request: OversizedPngThumbnailWorkerRequest) => {
  void streamDownscaleOversizedPng(request.filePath, {
    maxWidth: request.maxWidth,
    maxHeight: request.maxHeight,
    maxFileBytes: request.maxFileBytes
  })
    .then((result) => {
      if (!result) {
        const response: OversizedPngThumbnailWorkerResponse = {
          id: request.id,
          ok: true,
          result: null
        }
        port.postMessage(response)
        return
      }
      const response: OversizedPngThumbnailWorkerResponse = {
        id: request.id,
        ok: true,
        result: { width: result.width, height: result.height, bytes: result.bytes }
      }
      const transfer =
        result.bytes.buffer instanceof ArrayBuffer &&
        result.bytes.byteOffset === 0 &&
        result.bytes.byteLength === result.bytes.buffer.byteLength
          ? [result.bytes.buffer]
          : []
      port.postMessage(response, transfer)
    })
    .catch((error: unknown) => {
      const response: OversizedPngThumbnailWorkerResponse = {
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
      port.postMessage(response)
    })
})
