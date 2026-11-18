import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

/** Hold requests until the session's newest proxy policy settles. */
export function installElectronProxyRequestGuard(proxySession: Session): void {
  proxySession.webRequest.onBeforeRequest((_details, callback) => {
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
