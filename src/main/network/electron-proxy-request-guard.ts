import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

/** Hold requests until the session's newest proxy policy settles. */
export function installElectronProxyRequestGuard(
  proxySession: Session,
  options?: { shouldBypass?: (url: string) => boolean }
): void {
  proxySession.webRequest.onBeforeRequest((details, callback) => {
    if (options?.shouldBypass?.(details.url)) {
      callback({})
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
