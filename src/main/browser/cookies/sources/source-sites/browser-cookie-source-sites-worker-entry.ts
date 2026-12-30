// Cookie database reads and staged imports run off the main thread.
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { replayStagedCookies } from '../../staging/browser-session-cookie-replay'
import { scanFirefox } from '../browser-cookie-detection'
import {
  countCookieImportSourceSites,
  countProfilePasswords,
  listCookieImportSourceSites
} from './browser-cookie-source-sites'
import type {
  CookieSourceSitesWorkerRequest,
  CookieSourceSitesWorkerResponse
} from './browser-cookie-source-sites-protocol'
import { errorMessage } from '../../../../../shared/errors/error-message'

installWorkerSendLedger('orca-cookie-source-sites')

if (!parentPort) {
  throw new Error('Cookie source sites worker requires a parent port.')
}
const port = parentPort

port.on('message', (request: CookieSourceSitesWorkerRequest) => {
  if (request.kind === 'site-count') {
    void countCookieImportSourceSites(request)
      .catch(() => undefined)
      .then((count) => {
        port.postMessage({
          id: request.id,
          kind: 'site-count',
          count
        } satisfies CookieSourceSitesWorkerResponse)
      })
    return
  }
  if (request.kind === 'profile-count') {
    port.postMessage({
      id: request.id,
      kind: 'profile-count',
      count: countProfilePasswords(request.directory)
    } satisfies CookieSourceSitesWorkerResponse)
    return
  }
  if (request.kind === 'firefox') {
    const respond = (result: Awaited<ReturnType<typeof scanFirefox>>): void => {
      port.postMessage({
        id: request.id,
        kind: 'firefox',
        result
      } satisfies CookieSourceSitesWorkerResponse)
    }
    void scanFirefox(request.directory).then(respond, (error: unknown) => {
      console.warn('[browser] Firefox discovery failed', error)
      respond(null)
    })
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
        result: { ok: false, reason: errorMessage(error) }
      }
      port.postMessage(response)
    }
  )
})
