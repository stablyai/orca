import type { ObservedBrowserGuestGesture } from '../input/browser-guest-input-gesture'
import { parseBrowserPopupWindowFeatures } from './browser-popup-window-features'

export type NewBrowserTabPopupRequest = {
  url: string
  frameName: string
  disposition: string
  postBody?: Electron.PostBody | null
  features?: string
}

// Explicit geometry (width/height/position) marks an opener-attached popup such as an OAuth dialog;
// noopener/noreferrer alone do not.
export function hasExplicitBrowserPopupWindowFeatures(features?: string): boolean {
  const parsed = parseBrowserPopupWindowFeatures(features)
  return (
    parsed.width !== undefined ||
    parsed.height !== undefined ||
    parsed.x !== undefined ||
    parsed.y !== undefined
  )
}

// Keep named and OAuth popups attached to their opener; tab conversion returns null to the page.
export function isNewBrowserTabPopupIntent(details: NewBrowserTabPopupRequest): boolean {
  return (
    isBrowserTabPopupRequest(details) &&
    !isBlankBrowserPopupUrl(details.url) &&
    !isOAuthAuthorizationUrl(details.url)
  )
}

// Preload reports trusted Shift+Cmd/Ctrl clicks; main still requires its own desktop-user mouse gesture.
export function isSystemBrowserChordPopupRequest(
  details: Pick<NewBrowserTabPopupRequest, 'disposition' | 'postBody'>,
  observed: ObservedBrowserGuestGesture | null
): boolean {
  return (
    !details.postBody &&
    observed?.byAgent === false &&
    observed.systemBrowserChord &&
    details.disposition === 'foreground-tab'
  )
}

// A link and a featureless `window.open(url, '_blank')` arrive alike; only the created child's opener tells them apart.
// A paired viewer can't see this desktop's child windows, so its opens stay tabs, as do unclicked opens, background tabs (no child) and file links.
export function waitsForPopupOpener(
  details: NewBrowserTabPopupRequest,
  observed: ObservedBrowserGuestGesture | null
): boolean {
  if (!isNewBrowserTabPopupIntent(details) || normalizeBrowserPopupUrl(details.url) === null) {
    return false
  }
  if (details.disposition === 'foreground-tab') {
    return observed?.fromThisDesktop === true
  }
  // Featureless new-window opens resolve their opener through the created child. Unobserved scripted
  // opens must wait for that check too, or scripts that need window.opener lose it to a URL-only tab.
  // Paired-viewer opens (observed, but not from this desktop) still convert immediately.
  return (
    details.disposition === 'new-window' &&
    (observed?.fromThisDesktop === true || observed === null)
  )
}

// Reopening by URL drops the opener and POST body. A featureless new-window request is a link-style
// open (some guests report target=_blank clicks with this disposition); explicit popup geometry stays a popup.
export function isBrowserTabPopupRequest(details: {
  frameName: string
  disposition: string
  postBody?: Electron.PostBody | null
  features?: string
}): boolean {
  return (
    details.frameName === '' &&
    (details.disposition === 'foreground-tab' ||
      details.disposition === 'background-tab' ||
      (details.disposition === 'new-window' &&
        !hasExplicitBrowserPopupWindowFeatures(details.features))) &&
    !details.postBody
  )
}

export function isBlankBrowserPopupUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'about:' && url.pathname === 'blank' && url.search === ''
  } catch {
    return false
  }
}

export function normalizeBrowserPopupUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') {
    return null
  }
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' || url.protocol === 'http:' || isBlankBrowserPopupUrl(rawUrl)
      ? url.href
      : null
  } catch {
    return null
  }
}

export function isOAuthAuthorizationUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return false
    }
    const params = url.searchParams
    if (!params.get('client_id')?.trim() || !params.get('redirect_uri')?.trim()) {
      return false
    }
    const responseTypes = params.get('response_type')?.trim().split(/\s+/) ?? []
    if (responseTypes.length === 1 && responseTypes[0] === 'none') {
      return true
    }
    return (
      responseTypes.length > 0 &&
      new Set(responseTypes).size === responseTypes.length &&
      responseTypes.every((type) => type === 'code' || type === 'token' || type === 'id_token')
    )
  } catch {
    return false
  }
}
