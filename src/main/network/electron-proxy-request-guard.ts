import type { OnBeforeRequestListenerDetails, Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

// Only these can leave through a proxy; the app's own page and local schemes never wait on policy.
const PROXIED_SCHEME = /^(?:https?|wss?):/i

/**
 * Hold requests until the session's newest proxy policy settles. A session has one `onBeforeRequest` listener, so
 * this also asks `allowsLocalRequest` about schemes that never reach the proxy.
 */
export function installElectronProxyRequestGuard(
  proxySession: Session,
  allowsLocalRequest: (details: OnBeforeRequestListenerDetails) => boolean
): void {
  proxySession.webRequest.onBeforeRequest((details, callback) => {
    if (!PROXIED_SCHEME.test(details.url)) {
      callback(allowsLocalRequest(details) ? {} : { cancel: true })
      return
    }
    const checkReadiness = (): void => {
      const readiness = getProxySessionApplicationReadiness(proxySession)
      if (typeof readiness === 'boolean') {
        callback(readiness ? {} : { cancel: true })
      } else {
        // A proxy edit can queue between the wait settling and this continuation.
        void readiness.then(checkReadiness)
      }
    }
    checkReadiness()
  })
}
