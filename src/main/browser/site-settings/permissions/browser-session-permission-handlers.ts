import {
  protectBrowserGuestMedia,
  registerBrowserSessionNotificationGrant
} from '../../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { isRemoteCliDrivenGuest } from '../../desktop-browser-bridge/remote-cli-driven-workspaces'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { hasSystemLocationAccess, requestSystemLocationAccess } from './browser-location-access'
import { hasSystemMediaAccess, requestSystemMediaAccess } from './browser-media-access'
import {
  isAutoGrantedBrowserSessionPermission,
  browserSitePermissionsFor
} from './browser-session-permission-policy'
import {
  answerBrowserLocalNetworkCheck,
  browserSitePermissionRequestingOrigin,
  decideBrowserSitePermissions,
  isBrowserSitePermissionAllowed
} from './browser-site-permission-prompt'
import {
  registerBrowserSessionSitePermissions,
  savedBrowserSitePermissions,
  sessionBrowserSitePermissions
} from './browser-site-permission-memory'
import {
  allowsBrowserWebAuthnPermission,
  installBrowserWebAuthnAccessHandlers
} from '../../webauthn/browser-webauthn-access'

// Pages another machine drives must not read the desktop clipboard.
function deniesRemoteDrivenClipboardRead(
  permission: string,
  webContentsId: number | undefined,
  options: BrowserSessionPermissionOptions
): boolean {
  return (
    permission === 'clipboard-read' &&
    (options.clipboardRead === false || isRemoteCliDrivenGuest(webContentsId))
  )
}

type RestrictedFileSystemAccessListener = (
  event: Electron.Event,
  details: Electron.FileSystemAccessRestrictedDetails,
  callback: (action: 'allow' | 'deny' | 'tryAgain') => void
) => void

// Chromium waits for an answer on blocklisted system folders; without one the page hangs.
export const denyRestrictedFileSystemAccess: RestrictedFileSystemAccessListener = (
  _event,
  _details,
  callback
) => callback('deny')

export const handleRestrictedFileSystemAccess: RestrictedFileSystemAccessListener = (
  _event,
  details,
  callback
) => {
  callback('deny')
  if (details.webContents) {
    browserManager.notifyPermissionDenied({
      guestWebContentsId: details.webContents.id,
      permission: 'fileSystem',
      rawUrl: details.origin
    })
  }
}

function resolvePermissionNoticeUrl(
  webContents: Electron.WebContents,
  details: Electron.PermissionRequest | undefined
): string {
  const requestingUrl = details?.requestingUrl
  if (!requestingUrl) {
    return webContents.getURL()
  }
  try {
    return new URL(requestingUrl).origin === 'null' ? '' : requestingUrl
  } catch {
    return ''
  }
}

export type BrowserSessionPermissionOptions = {
  /** Off where another machine can script pages and reuse their stored file handles. */
  fileSystemAccess?: boolean
  /** Session-only answers are not persisted to a browser profile. */
  sitePermissions?: 'saved' | 'session'
  /** Off where another machine can script every page; a person's own paste still works. */
  clipboardRead?: boolean
}

export function installBrowserSessionPermissionHandlers(
  sess: Session,
  profile: BrowserSessionProfile,
  options: BrowserSessionPermissionOptions
): void {
  const { partition } = profile
  // Electron answers every File System Access grant here, overriding Chromium's own;
  // the user's pick or drop is the consent, and handles a site stores keep their access.
  const grantsFileSystem = options.fileSystemAccess !== false
  const isAutoGranted = (permission: string): boolean =>
    isAutoGrantedBrowserSessionPermission(permission) ||
    (grantsFileSystem && permission === 'fileSystem')
  const siteMemory =
    options.sitePermissions === 'session'
      ? sessionBrowserSitePermissions(partition)
      : savedBrowserSitePermissions(profile.id)
  registerBrowserSessionSitePermissions(sess, siteMemory)
  registerBrowserSessionNotificationGrant(sess, (pageUrl) =>
    isBrowserSitePermissionAllowed({
      source: { pageUrl, frameOrigin: pageUrl },
      memory: siteMemory,
      permissions: ['notifications']
    })
  )
  sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (
      permission === 'openExternal' &&
      browserManager.requestExternalAppLaunch(
        webContents,
        'externalURL' in details ? details.externalURL : undefined,
        () => resolvePermissionNoticeUrl(webContents, details) || null
      )
    ) {
      // Orca launches approved apps itself; deny Chromium's duplicate launch.
      callback(false)
      return
    }
    // Capture the requesting URL before async handling; opaque frames have no named site.
    const rawUrl = resolvePermissionNoticeUrl(webContents, details)
    const notifyDenied = (): void =>
      browserManager.notifyPermissionDenied({
        guestWebContentsId: webContents.id,
        permission,
        rawUrl
      })
    if (deniesRemoteDrivenClipboardRead(permission, webContents.id, options)) {
      notifyDenied()
      callback(false)
      return
    }
    const mediaRequest = 'mediaTypes' in details ? details : undefined
    const sitePermissions = browserSitePermissionsFor(permission, mediaRequest?.mediaTypes)
    if (!sitePermissions) {
      const allowed = isAutoGranted(permission)
      if (!allowed) {
        notifyDenied()
      }
      callback(allowed)
      return
    }
    const decide = async (): Promise<boolean> => {
      const pageUrl = webContents.getURL()
      const frameOrigin = sitePermissions.includes('notifications')
        ? browserSitePermissionRequestingOrigin(webContents, details)
        : null
      const allowed = await decideBrowserSitePermissions({
        requester: webContents,
        frameOrigin,
        memory: siteMemory,
        permissions: sitePermissions
      })
      if (!allowed) {
        return false
      }
      if (permission === 'media') {
        // macOS also gates camera and mic per app; distinguish OS refusal from a site decision.
        const granted = await requestSystemMediaAccess(mediaRequest)
        if (!granted) {
          notifyDenied()
        }
        return granted
      }
      if (permission === 'geolocation') {
        // macOS also gates Location Services per app; deny immediately instead of timing out in Chromium.
        const granted = await requestSystemLocationAccess()
        if (!granted) {
          notifyDenied()
          return false
        }
        // Re-check site permission in case the user blocked or reset the site while the OS prompt was open.
        return isBrowserSitePermissionAllowed({
          source: { pageUrl, frameOrigin },
          memory: siteMemory,
          permissions: sitePermissions
        })
      }
      return true
    }
    void decide().then(
      (allowed) => {
        if (allowed && permission === 'media') {
          protectBrowserGuestMedia(webContents)
        }
        callback(allowed)
      },
      (error: unknown) => {
        console.error('[permissions] Browser site permission failed:', error)
        callback(false)
      }
    )
  })
  sess.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (deniesRemoteDrivenClipboardRead(permission, webContents?.id, options)) {
      return false
    }
    if (allowsBrowserWebAuthnPermission(permission, details)) {
      return true
    }
    const sitePermissions = browserSitePermissionsFor(
      permission,
      details?.mediaType ? [details.mediaType] : undefined
    )
    if (sitePermissions) {
      const source = {
        // Service-worker checks have no WebContents; use their requesting origin.
        pageUrl: webContents?.getURL() ?? requestingOrigin,
        // Checks supply the frame's inherited origin.
        frameOrigin: requestingOrigin
      }
      if (sitePermissions.includes('local-network')) {
        return answerBrowserLocalNetworkCheck({
          requester: webContents,
          source,
          memory: siteMemory
        })
      }
      const allowed =
        isBrowserSitePermissionAllowed({
          source,
          memory: siteMemory,
          permissions: sitePermissions
        }) &&
        (permission !== 'media' || hasSystemMediaAccess(details?.mediaType)) &&
        (permission !== 'geolocation' || hasSystemLocationAccess())
      if (allowed && permission === 'media' && webContents) {
        protectBrowserGuestMedia(webContents)
      }
      return allowed
    }
    return isAutoGranted(permission)
  })
  installBrowserWebAuthnAccessHandlers(sess)
}
