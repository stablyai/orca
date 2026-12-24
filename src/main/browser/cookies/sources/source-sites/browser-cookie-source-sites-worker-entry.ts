// Cookie database reads and staged imports run off the main thread.
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { replayStagedCookies } from '../../staging/browser-session-cookie-replay'
import { detectFirefox } from '../browser-cookie-detection'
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
  if (request.kind === 'firefox') {
    const respond = (browser: Awaited<ReturnType<typeof detectFirefox>>): void => {
      port.postMessage({
        id: request.id,
        kind: 'firefox',
        browser
      } satisfies CookieSourceSitesWorkerResponse)
    }
    void detectFirefox(request).then(respond, () => respond(null))
    return
  }
  if (request.kind === 'replay') {
    const completed = replayStagedCookies(request.replay)
    port.postMessage({
      id: request.id,
      kind: 'replay',
      completed
    } satisfies CookieSourceSitesWorkerResponse)
    return
  }
  void listCookieImportSourceSites(request).then(
    (result) => {
      const response: CookieSourceSitesWorkerResponse = { id: request.id, kind: 'list', result }
      port.postMessage(response)
    },
    (error: unknown) => {
      const response: CookieSourceSitesWorkerResponse = {
        id: request.id,
        kind: 'list',
        result: { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
      port.postMessage(response)
    }
  )
})
