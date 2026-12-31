import { app, session } from 'electron'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { scheduleWindowsToastActivatorRegistration } from '../ipc/notifications/windows-toast-activator-registration'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { installElectronProxyRequestGuard } from '../network/electron-proxy-request-guard'
import { getWindowsNotificationAppUserModelId } from '../notifications/windows-notification-app-user-model-id'
import { updateGpuAccelerationAboutPanel } from './gpu-recovery/gpu-lifecycle'
import { mainProcessState as state } from './main-process-state'

export function installBackendSessionLoginGuard(): void {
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

export function installBackendAppIdentityAndCertificates(): void {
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
  const identity = state.devInstanceIdentity
  if (!identity) {
    throw new Error('Development identity is unavailable')
  }
  if (process.platform === 'win32') {
    app.setAppUserModelId(getWindowsNotificationAppUserModelId())
  }
  scheduleWindowsToastActivatorRegistration()
  app.setName(identity.appName)
  if (process.platform === 'darwin') {
    app.dock?.setBadge('')
  }
  updateGpuAccelerationAboutPanel()
}
