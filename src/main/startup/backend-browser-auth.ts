import { app, session } from 'electron'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { installElectronProxyRequestGuard } from '../network/electron-proxy-request-guard'

export function installBackendBrowserLogin(): void {
  installElectronProxyRequestGuard(session.defaultSession)
  app.on('login', (event, webContents, details, authInfo, callback) => {
    handleElectronProxyLogin(
      event,
      webContents,
      details,
      authInfo,
      callback,
      session.defaultSession
    )
    getLoadedBrowserHub()?.handleBrowserGuestLogin(event, webContents, details, authInfo, callback)
  })
}

export function installBackendCertificateHandler(): void {
  app.on(
    'certificate-error',
    (event, webContents, url, error, certificate, callback, isMainFrame) => {
      const hub = getLoadedBrowserHub()
      // No browser guest exists before the hub loads; reject like its unmanaged-guest path.
      if (!hub) {
        callback(false)
        return
      }
      hub.browserCertificateTrustController.handleCertificateError({
        event,
        webContents,
        url,
        error,
        certificate,
        callback,
        isMainFrame
      })
    }
  )
}
