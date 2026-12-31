// Reads a PDF's text off the host's main thread: a long PDF would otherwise freeze the window.
import { parentPort } from 'node:worker_threads'
import { PackedCharacterMapFactory } from './google-pdf-packed-character-maps'
import { pdfText } from './google-pdf-text'
import type { PdfTextWorkerRequest, PdfTextWorkerResponse } from './google-pdf-text-worker-protocol'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { errorMessage } from '#shared/errors/error-message'

installWorkerSendLedger('orca-google-pdf-text')

if (!parentPort) {
  throw new Error('PDF text worker requires a parent port.')
}
const port = parentPort
// Only a server slot ships the packed maps; the app and a checkout read the cMapUrl folder.
const dataFactory =
  process.env.ORCA_ORCAD_SLOT_BUNDLE === '1' ? PackedCharacterMapFactory : undefined

port.on('message', (request: PdfTextWorkerRequest) => {
  void pdfText(request.data, request.cMapUrl, dataFactory).then(
    ({ text, pages }) => {
      const response: PdfTextWorkerResponse = { id: request.id, ok: true, text, pages }
      port.postMessage(response)
    },
    (error: unknown) => {
      const response: PdfTextWorkerResponse = {
        id: request.id,
        ok: false,
        error: errorMessage(error)
      }
      port.postMessage(response)
    }
  )
})
