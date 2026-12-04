// Decodes and re-encodes TIFFs off the main thread: a large scan takes seconds in JS.
import { parentPort } from 'node:worker_threads'
import { readFile, writeFile } from 'node:fs/promises'
import { tiffToJpeg } from './tiff-to-jpeg'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import type { TiffToJpegRequest, TiffToJpegResponse } from './tiff-to-jpeg-worker-protocol'

installWorkerSendLedger('orca-tiff-to-jpeg')
// utif2 prints the tile grid of every tiled TIFF it decodes.
console.log = () => {}

if (!parentPort) {
  throw new Error('TIFF conversion worker requires a parent port.')
}
const port = parentPort

port.on('message', (request: TiffToJpegRequest) => {
  void readFile(request.sourcePath)
    .then((bytes) => writeFile(request.outputPath, tiffToJpeg(bytes)))
    .then(
      () => port.postMessage({ id: request.id, ok: true } satisfies TiffToJpegResponse),
      (error: unknown) =>
        port.postMessage({
          id: request.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        } satisfies TiffToJpegResponse)
    )
})
