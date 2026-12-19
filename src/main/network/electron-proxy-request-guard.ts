import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

// Only these can leave through a proxy; the app's own page and local schemes never wait on policy.
const PROXIED_SCHEME = /^(?:https?|wss?):/i

/** Hold requests until the session's newest proxy policy settles. */
export function installElectronProxyRequestGuard(proxySession: Session): void {
  proxySession.webRequest.onBeforeRequest((details, callback) => {
    if (!PROXIED_SCHEME.test(details.url)) {
      callback({})
      return
    }
    const checkReadiness = (): void => {
      const readiness = getProxySessionApplicationReadiness(proxySession)
      if (typeof readiness === 'boolean') {
        callback(readiness ? {} : { cancel: true })
      } else {
        // A proxy edit can queue between the wait settling and this continuation.
        // Rejection fails closed; an unanswered callback hangs every intercepted request (#43913).
        void readiness.then(checkReadiness, () => callback({ cancel: true }))
      }
    }
    checkReadiness()
  })
}
