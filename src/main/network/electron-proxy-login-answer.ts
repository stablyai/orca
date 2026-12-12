import type { AuthInfo, ClientRequest } from 'electron'
import type { ProxySession } from './electron-default-proxy-session'
import { getElectronProxyCredentialsForChallenge } from './electron-proxy-credentials'

/** Chromium requests outside a webContents (net.request) cancel a proxy auth challenge unless a listener answers it. */
export function attachElectronProxyLogin(
  request: ClientRequest,
  proxySession: ProxySession
): () => void {
  let challenged = false
  const listener = (
    authInfo: AuthInfo,
    callback: (username?: string, password?: string) => void
  ): void => {
    // A repeat challenge means the proxy rejected these credentials; cancel instead of looping.
    const credentials = challenged
      ? null
      : getElectronProxyCredentialsForChallenge(proxySession, authInfo)
    challenged = true
    if (credentials) {
      callback(credentials.username, credentials.password)
    } else {
      callback()
    }
  }
  request.on('login', listener)
  return () => request.off('login', listener)
}
