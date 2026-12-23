import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'
import { isAllowedChatPreviewRequest } from '../media/chat-address-preview-grants'

// Only these can leave through a proxy; the app's own page and local schemes never wait on policy.
const PROXIED_SCHEME = /^(?:https?|wss?):/i

/** Hold requests until the session's newest proxy policy settles. */
export function installElectronProxyRequestGuard(proxySession: Session): void {
  proxySession.webRequest.onBeforeRequest((details, callback) => {
    if (!PROXIED_SCHEME.test(details.url)) {
      callback(isAllowedChatPreviewRequest(details) ? {} : { cancel: true })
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
