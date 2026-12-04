import { webContents } from 'electron'

import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '../../../../shared/browser/site-settings/browser-site-permission'
import { isEligibleLocalCertificateHost } from '../../../../shared/browser/navigation/browser-url'
import { browserPagePromptOrigin, browserSitePermissionOrigin } from './browser-page-prompts'

/** The frame that asked, read once while it is live. */
export type BrowserExternalAppInitiator = {
  /** The frame's security origin: `"null"` when sandboxed or opaque, its creator's for about:blank. */
  origin: string
  url: string
  /** The requesting tab's own main frame, not a subframe and not another window driving it. */
  isRequesterMainFrame: boolean
}

/** Where a request to open another app came from; each entry point names itself. */
export type BrowserExternalAppRequestSource =
  | { kind: 'will-navigate'; isMainFrame: boolean; initiator: BrowserExternalAppInitiator | null }
  | { kind: 'will-redirect'; initiator: BrowserExternalAppInitiator | null }
  | { kind: 'window-open'; referrerUrl: string | null }
  | { kind: 'open-external-permission'; requestingUrl: string | null }

export type BrowserExternalAppAttribution = {
  /** Named in the prompt; null words it without a site. */
  origin: string | null
  /** The site an answer is remembered for and read back from; null offers no checkbox. */
  site: string | null
  /** The saved answer may open the app without a click. */
  autoAdmissible: boolean
}

/** Null when the frame is gone or cannot be read: such a request never opens an app unasked. */
export function readBrowserExternalAppInitiator(
  frame: Electron.WebFrameMain | null | undefined,
  requester: Electron.WebContents
): BrowserExternalAppInitiator | null {
  try {
    if (!frame || frame.isDestroyed()) {
      return null
    }
    return {
      origin: frame.origin,
      url: frame.url,
      isRequesterMainFrame: frame.parent === null && webContents.fromFrame(frame) === requester
    }
  } catch {
    return null
  }
}

// As in Chrome, remember only sites a network attacker can't impersonate.
function isRememberableSite(site: string): boolean {
  if (site === BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN) {
    return true
  }
  try {
    const { protocol, hostname } = new URL(site)
    return (
      protocol === 'https:' || (protocol === 'http:' && isEligibleLocalCertificateHost(hostname))
    )
  } catch {
    return false
  }
}

function rememberable(site: string | null): string | null {
  return site !== null && isRememberableSite(site) ? site : null
}

function fromNavigation(
  initiator: BrowserExternalAppInitiator | null,
  tabUrl: string | null
): { origin: string | null; site: string | null } {
  // A load the browser started, or whose frame is gone, has no page to credit.
  if (!initiator) {
    return { origin: null, site: null }
  }
  if (initiator.origin === BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN) {
    return { origin: null, site: BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN }
  }
  const origin = initiator.origin === 'null' ? null : browserPagePromptOrigin(initiator.origin)
  // Opaque frames (sandboxed, data:) answer for the tab's site, like other site permissions.
  return { origin, site: rememberable(origin ?? browserSitePermissionOrigin(tabUrl)) }
}

/**
 * Who asked to open another app, and whether a saved answer may open it without a click: only
 * when the tab's own main frame navigates itself, from a site a network attacker can't impersonate.
 * Redirects, subframes, other windows, popups and local files keep asking.
 */
export function attributeBrowserExternalAppRequest(
  source: BrowserExternalAppRequestSource,
  tabUrl: string | null
): BrowserExternalAppAttribution {
  if (source.kind === 'window-open' || source.kind === 'open-external-permission') {
    const origin = browserPagePromptOrigin(
      source.kind === 'window-open' ? source.referrerUrl : source.requestingUrl
    )
    return {
      origin,
      site: rememberable(origin ?? browserSitePermissionOrigin(tabUrl)),
      autoAdmissible: false
    }
  }
  const { origin, site } = fromNavigation(source.initiator, tabUrl)
  const autoAdmissible =
    source.kind === 'will-navigate' &&
    source.isMainFrame &&
    source.initiator?.isRequesterMainFrame === true &&
    origin !== null &&
    site === origin &&
    origin !== BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN
  return { origin, site, autoAdmissible }
}
