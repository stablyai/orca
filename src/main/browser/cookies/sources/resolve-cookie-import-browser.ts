import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import { selectBrowserProfile } from './browser-cookie-detection'
import type { DetectedBrowser } from './browser-cookie-source-profiles'
import { detectInstalledBrowserByFamily } from './installed-browser-detection'

// Electron-free, so the site-list worker resolves profiles exactly as the import does.
/** The detected browser profile an import or listing reads, or why it can't be read. */
export async function resolveCookieImportBrowser(request: {
  browserFamily: string
  browserProfile?: string
}): Promise<DetectedBrowser | BrowserCookieImportFailure> {
  // Profile names become filesystem path segments.
  if (
    request.browserProfile &&
    (/[/\\]/.test(request.browserProfile) || request.browserProfile.includes('..'))
  ) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }
  const detected = await detectInstalledBrowserByFamily(request.browserFamily, {
    profileDirectory: request.browserProfile
  })
  if (!detected) {
    return browserCookieImportFailure('browserNotFound')
  }
  if (detected.privacyDenied) {
    return browserCookieImportFailure('macFullDiskAccess', { browser: detected.label })
  }
  if (!request.browserProfile || request.browserProfile === detected.selectedProfile) {
    return detected
  }
  const reselected = await selectBrowserProfile(detected, request.browserProfile)
  return (
    reselected ??
    browserCookieImportFailure('browserProfileDatabaseMissing', {
      profile: request.browserProfile
    })
  )
}
