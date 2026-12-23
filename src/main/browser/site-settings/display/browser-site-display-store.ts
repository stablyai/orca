import {
  isBrowserSiteColorScheme,
  type BrowserSiteDisplay
} from '../../../../shared/browser/site-settings/browser-site-display'
import { normalizeBrowserPageZoomLevel } from '../../../../shared/browser/site-settings/browser-page-zoom'
import { createBrowserProfileSiteStore } from '../browser-profile-site-store'

// Drop the legacy shared local-files key so old global display settings do not linger.
const LEGACY_LOCAL_FILES_SITE_KEY = 'file://'

function parseSiteDisplay(value: unknown, site: string): BrowserSiteDisplay | null {
  if (site === LEGACY_LOCAL_FILES_SITE_KEY || !value || typeof value !== 'object') {
    return null
  }
  const display: BrowserSiteDisplay = {}
  if ('zoomLevel' in value && typeof value.zoomLevel === 'number') {
    display.zoomLevel = normalizeBrowserPageZoomLevel(value.zoomLevel)
  }
  if ('colorScheme' in value && isBrowserSiteColorScheme(value.colorScheme)) {
    display.colorScheme = value.colorScheme
  }
  if ('fitWidth' in value && value.fitWidth === true) {
    display.fitWidth = true
  }
  return Object.keys(display).length > 0 ? display : null
}

const store = createBrowserProfileSiteStore({
  fileName: 'browser-site-display.json',
  description: 'site zoom and appearance',
  parseEntry: parseSiteDisplay
})

export function configureBrowserSiteDisplayStore(profileDirectory: string): void {
  store.configure(profileDirectory)
}

export function getBrowserSiteDisplay(profileId: string, site: string): BrowserSiteDisplay {
  return store.get(profileId, site) ?? {}
}

/** Undefined fields are forgotten; a site left with nothing is dropped. */
export function updateBrowserSiteDisplay(
  profileId: string,
  site: string,
  update: BrowserSiteDisplay
): void {
  store.set(profileId, site, parseSiteDisplay({ ...store.get(profileId, site), ...update }, site))
}

export function forgetBrowserSiteDisplay(profileId: string): void {
  store.forget(profileId)
}
