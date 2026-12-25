// Stitches and encodes tiled screenshots off Electron main so large captures never stall the UI.
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { stitchPngTiles } from './cdp-screenshot-stitch'
import type {
  ScreenshotStitchWorkerRequest,
  ScreenshotStitchWorkerResponse
} from './cdp-screenshot-stitch-worker-protocol'
import { errorMessage } from '../../../../shared/errors/error-message'

installWorkerSendLedger('orca-screenshot-stitch')

if (!parentPort) {
  throw new Error('Screenshot stitch worker requires a parent port.')
}
const port = parentPort

port.on('message', (request: ScreenshotStitchWorkerRequest) => {
  try {
    const stitched = stitchPngTiles(request.plan, request.tiles, request.outputFormat)
    const response: ScreenshotStitchWorkerResponse = {
      id: request.id,
      ok: true,
      format: stitched.format,
      width: stitched.width,
      height: stitched.height,
      bytes: stitched.bytes
    }
    const transfer =
      stitched.bytes.buffer instanceof ArrayBuffer &&
      stitched.bytes.byteOffset === 0 &&
      stitched.bytes.byteLength === stitched.bytes.buffer.byteLength
        ? [stitched.bytes.buffer]
        : []
    port.postMessage(response, transfer)
  } catch (error) {
    const response: ScreenshotStitchWorkerResponse = {
      id: request.id,
      ok: false,
      error: errorMessage(error)
    }
    port.postMessage(response)
  }
})
