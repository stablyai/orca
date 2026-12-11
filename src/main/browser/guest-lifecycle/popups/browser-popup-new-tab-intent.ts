import type { ObservedBrowserGuestGesture } from '../input/browser-guest-input-gesture'

export type NewBrowserTabPopupRequest = {
  url: string
  frameName: string
  disposition: string
  postBody?: Electron.PostBody | null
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
  observed: ObservedBrowserGuestGesture | null,
  desktopUserActivation = observed?.fromThisDesktop === true
): boolean {
  return (
    (observed?.fromThisDesktop === true || desktopUserActivation) &&
    details.disposition === 'foreground-tab' &&
    isNewBrowserTabPopupIntent(details) &&
    normalizeBrowserPopupUrl(details.url) !== null
  )
}

// Reopening by URL drops the opener and POST body.
export function isBrowserTabPopupRequest(details: {
  frameName: string
  disposition: string
  postBody?: Electron.PostBody | null
}): boolean {
  return (
    details.frameName === '' &&
    (details.disposition === 'foreground-tab' || details.disposition === 'background-tab') &&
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

function isOAuthAuthorizationUrl(rawUrl: string): boolean {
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
