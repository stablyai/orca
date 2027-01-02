import type { Session } from 'electron'
import {
  hasSystemMediaAccess,
  requestSystemMediaAccess
} from '../../browser/site-settings/permissions/browser-media-access'
import { isFullTrustWindowSender } from '../app-window-registry'
import { isPluginFramePermissionRequest } from './host-frame-permission-policy'

export function installMainWindowPermissions(session: Session): void {
  const allowedPermissions = new Set(['media', 'fullscreen', 'pointerLock'])
  session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    // Plugin srcdoc frames share this session but never the app's trust.
    if (isPluginFramePermissionRequest(details)) {
      callback(false)
      return
    }
    if (permission === 'media') {
      void requestSystemMediaAccess(details).then(callback, (error: unknown) => {
        console.error('[permissions] Failed to request media access:', error)
        callback(false)
      })
      return
    }
    callback(allowedPermissions.has(permission))
  })
  session.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    // Electron's typings omit 'local-fonts', which Chromium checks before queryLocalFonts().
    const permissionName: string = permission
    // Only a full-trust app frame's font picker may list fonts; not subframes or other default-session pages.
    if (permissionName === 'local-fonts') {
      return !!webContents && isFullTrustWindowSender(webContents) && details.isMainFrame === true
    }
    if (permission !== 'media') {
      return allowedPermissions.has(permission)
    }
    return hasSystemMediaAccess(details?.mediaType)
  })
}
