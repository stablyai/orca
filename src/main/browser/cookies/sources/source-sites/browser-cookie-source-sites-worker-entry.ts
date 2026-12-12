// Lists a source browser's sites off the main thread: it copies and reads that browser's cookie store.
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { listCookieImportSourceSites } from './browser-cookie-source-sites'
import type {
  CookieSourceSitesWorkerRequest,
  CookieSourceSitesWorkerResponse
} from './browser-cookie-source-sites-protocol'

installWorkerSendLedger('orca-cookie-source-sites')

if (!parentPort) {
  throw new Error('Cookie source sites worker requires a parent port.')
}
const port = parentPort

port.on('message', (request: CookieSourceSitesWorkerRequest) => {
  void listCookieImportSourceSites(request).then(
    (result) => {
      const response: CookieSourceSitesWorkerResponse = { id: request.id, result }
      port.postMessage(response)
    },
    (error: unknown) => {
      const response: CookieSourceSitesWorkerResponse = {
        id: request.id,
        result: { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
      port.postMessage(response)
    }
  )
})
