import type { ObservedBrowserGuestGesture } from '../input/browser-guest-input-gesture'
import { hasExplicitBrowserPopupWindowFeatures } from './browser-popup-window-features'

export type NewBrowserTabPopupRequest = {
  url: string
  frameName: string
  disposition: string
  postBody?: Electron.PostBody | null
  features?: string
}

export function isUnnamedBrowserPopupFrame(frameName: string): boolean {
  return frameName === '' || frameName.toLowerCase() === '_blank'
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
// Wait for the child when either this desktop or a streamed viewer can present an opener-attached popup.
export function waitsForPopupOpener(
  details: NewBrowserTabPopupRequest,
  observed: ObservedBrowserGuestGesture | null,
  options?: { allowViewerPopup?: boolean }
): boolean {
  const canPresentPopup =
    observed?.fromThisDesktop === true || (options?.allowViewerPopup === true && observed !== null)
  return (
    canPresentPopup &&
    (details.disposition === 'foreground-tab' || details.disposition === 'new-window') &&
    isNewBrowserTabPopupIntent(details) &&
    normalizeBrowserPopupUrl(details.url) !== null
  )
}

// Reopening by URL drops the opener and POST body. Featureless new-window opens (e.g. Shift+Click or
// OpenURL guest paths) behave like tabs when opener-less; explicit popup features stay popups.
// Named targets (e.g. target="listing_123" with rel="noopener") also belong in tabs once proven opener-less,
// except OAuth authorization URLs which keep their popup window.
export function isBrowserTabPopupRequest(
  details: {
    url?: string
    frameName: string
    disposition: string
    postBody?: Electron.PostBody | null
    features?: string
  },
  options?: { allowNamedFrame?: boolean }
): boolean {
  const allowedFrame =
    isUnnamedBrowserPopupFrame(details.frameName) ||
    (options?.allowNamedFrame === true &&
      (details.url === undefined || !isOAuthAuthorizationUrl(details.url)))
  return (
    allowedFrame &&
    (details.disposition === 'foreground-tab' ||
      details.disposition === 'background-tab' ||
      (details.disposition === 'new-window' &&
        !hasExplicitBrowserPopupWindowFeatures(details.features))) &&
    !details.postBody
  )
}

export function shouldAnswerPopupAsBrowserTab(
  details: NewBrowserTabPopupRequest,
  observed: ObservedBrowserGuestGesture | null,
  childOpener: Electron.WebFrameMain | null | undefined,
  options?: { allowViewerPopup?: boolean; allowNamedOpenerlessTab?: boolean }
): boolean {
  return childOpener === undefined
    ? isNewBrowserTabPopupIntent(details) && !waitsForPopupOpener(details, observed, options)
    : childOpener === null &&
        isBrowserTabPopupRequest(details, {
          allowNamedFrame: options?.allowNamedOpenerlessTab === true
        })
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
