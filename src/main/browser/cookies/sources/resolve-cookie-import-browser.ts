import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieImportSelection,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import { detectInstalledBrowserByFamily, selectBrowserProfile } from './browser-cookie-detection'
import {
  isSafeBrowserProfileDirectory,
  type DetectedBrowser
} from './browser-cookie-source-profiles'

// Electron-free, so the site-list worker resolves profiles exactly as the import does.
export type BrowserImportProfile = {
  browserFamily: string
  browserProfile?: string
  refresh?: true
}

/** A request's browser and profile, or the saved Chrome profile its refresh token names on `previous`. */
export function resolveBrowserImportSelection(
  selection: BrowserCookieImportSelection,
  previous: BrowserSessionProfileSource | null | undefined
): BrowserImportProfile | BrowserCookieImportFailure {
  if ('refreshSourceId' in selection) {
    const saved = previous?.browserFamily === 'chrome' ? previous.chromeProfile : undefined
    if (
      !saved?.id ||
      saved.id !== selection.refreshSourceId ||
      !isSafeBrowserProfileDirectory(saved.directory)
    ) {
      return browserCookieImportFailure('savedChromeProfileUnavailable')
    }
    return { browserFamily: 'chrome', browserProfile: saved.directory, refresh: true }
  }
  if (selection.browserProfile && !isSafeBrowserProfileDirectory(selection.browserProfile)) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }
  if (!selection.browserFamily) {
    return browserCookieImportFailure('browserNotFound')
  }
  return selection
}

/** The detected browser profile an import or listing reads, or why it can't be read. */
export async function resolveCookieImportBrowser(
  request: BrowserImportProfile
): Promise<DetectedBrowser | BrowserCookieImportFailure> {
  // Profile names become filesystem path segments.
  if (
    request.browserProfile &&
    (/[/\\]/.test(request.browserProfile) || request.browserProfile.includes('..'))
  ) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }
  const detected = await detectInstalledBrowserByFamily(request.browserFamily)
  if (!detected) {
    return browserCookieImportFailure('browserNotFound')
  }
  // A refresh may only re-read the directory a Local State listing still knows.
  if (
    request.refresh &&
    (!detected.profilesFromLocalState ||
      !detected.profiles.some((profile) => profile.directory === request.browserProfile))
  ) {
    return browserCookieImportFailure('savedChromeProfileUnavailable')
  }
  if (!request.browserProfile || request.browserProfile === detected.selectedProfile) {
    return detected
  }
  const reselected = await selectBrowserProfile(detected, request.browserProfile)
  return (
    reselected ??
    (request.refresh
      ? browserCookieImportFailure('savedChromeProfileUnavailable')
      : browserCookieImportFailure('browserProfileDatabaseMissing', {
          profile: request.browserProfile
        }))
  )
}
