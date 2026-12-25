import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../../../shared/browser/navigation/browser-url'
import type { BrowserGuestMetadata } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-metadata'

export type PresentationState = {
  state?: BrowserGuestMetadata
  applicable: boolean
  presentationRequest?: object
  /** Bounded hold for a freshly woken guest before main's reopen flips loading=true. */
  wakeHoldUntil?: number
}

export const WAKE_PRESENTATION_HOLD_MS = 3_000

export function syncPresentationOnRefresh(
  entry: PresentationState,
  selected: BrowserGuestMetadata
): void {
  if (selected.loading) {
    delete entry.wakeHoldUntil
  }
  const wakeHold =
    entry.wakeHoldUntil !== undefined &&
    performance.now() < entry.wakeHoldUntil &&
    (selected.url === 'about:blank' || selected.url === 'data:text/html,')
  if (
    (!selected.loading && !wakeHold) ||
    selected.loadError ||
    selected.hasCertificateFailure ||
    selected.errorPage
  ) {
    delete entry.presentationRequest
    delete entry.wakeHoldUntil
  }
}

export function syncPresentationOnEvent(
  entry: PresentationState,
  state: BrowserGuestMetadata
): void {
  if (state.loading) {
    delete entry.wakeHoldUntil
  }
  if (
    state.kind === 'navigation' ||
    state.kind === 'in-page' ||
    (entry.applicable && (state.kind === 'stop' || state.kind === 'failure'))
  ) {
    delete entry.presentationRequest
    delete entry.wakeHoldUntil
  }
}

export function isGuestPresentationPreserved(
  entry: PresentationState | undefined,
  observedUrl: string,
  requestedUrl: string
): boolean {
  if (!entry?.presentationRequest) {
    return false
  }
  if (
    entry.wakeHoldUntil !== undefined &&
    performance.now() >= entry.wakeHoldUntil &&
    !entry.state?.loading
  ) {
    delete entry.presentationRequest
    delete entry.wakeHoldUntil
    return false
  }
  const norm = (url: string): string => {
    const safe = redactKagiSessionToken(url)
    return normalizeBrowserNavigationUrl(safe) ?? safe
  }
  return norm(observedUrl) !== norm(requestedUrl)
}
