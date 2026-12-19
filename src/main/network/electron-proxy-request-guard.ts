import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

// Only these can leave through a proxy; the app's own page and local schemes never wait on policy.
const PROXIED_SCHEME = /^(?:https?|wss?):/i

function isNonProxiedUrl(url: string): boolean {
  return !PROXIED_SCHEME.test(url)
}

/** Hold requests until the session's newest proxy policy settles. */
export function installElectronProxyRequestGuard(
  proxySession: Session,
  options?: { shouldBypass?: (url: string) => boolean }
): void {
  const shouldBypass = options?.shouldBypass ?? isNonProxiedUrl
  proxySession.webRequest.onBeforeRequest((details, callback) => {
    if (shouldBypass(details.url)) {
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
