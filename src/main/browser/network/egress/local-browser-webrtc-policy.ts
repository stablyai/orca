import { app, powerMonitor, type WebContents } from 'electron'
import { onProxySessionReadinessChanged } from '../../../network/proxy-session-readiness-listeners'
import { attachGuestNavigationTracking } from './local-browser-webrtc-navigation-tracker'
import {
  createTrackedGuestState,
  fenceTrackedGuest,
  type TrackedGuestState
} from './local-browser-webrtc-probe-targets'
import {
  FOCUS_REVERIFY_COOLDOWN_MS,
  getOrCreateSessionEntry,
  isLocalBrowserProfileSession,
  removeTrackedGuestFromSession,
  requestGuestReverification,
  requestSessionReverification,
  reverifyAllTrackedSessions,
  reverifyTrackedSessionsOnFocus
} from './local-browser-webrtc-session-state'

export { FOCUS_REVERIFY_COOLDOWN_MS }

const trackedGuestStates = new WeakMap<WebContents, TrackedGuestState>()

let nonWebviewGuardInstalled = false
let systemReverifyListenersInstalled = false

/** Fence and re-verify all tracked local profile guests after wake, unlock, or network return. */
export function reverifyLocalBrowserWebRtcPolicies(): void {
  reverifyAllTrackedSessions()
}

function ensureSystemReverifyListeners(): void {
  if (systemReverifyListenersInstalled) {
    return
  }
  systemReverifyListenersInstalled = true
  app.on('browser-window-focus', reverifyTrackedSessionsOnFocus)
  powerMonitor?.on?.('resume', reverifyLocalBrowserWebRtcPolicies)
  powerMonitor?.on?.('unlock-screen', reverifyLocalBrowserWebRtcPolicies)
}

onProxySessionReadinessChanged(requestSessionReverification)

/**
 * Tracks a local browser-profile browsing guest and keeps its WebRTC IP handling policy aligned
 * with both the session's proxy state and each guest's own http(s) frame origins: `'default'`
 * only when verified direct, `'disable_non_proxied_udp'` while proxied, transitioning, non-http(s),
 * failed, or unverified.
 */
export function syncLocalBrowserWebRtcPolicyForGuest(guest: WebContents): void {
  if (guest.isDestroyed() || !isLocalBrowserProfileSession(guest.session)) {
    return
  }
  ensureSystemReverifyListeners()
  const guestSession = guest.session
  const existing = trackedGuestStates.get(guest)
  if (!existing) {
    const guestState = createTrackedGuestState()
    trackedGuestStates.set(guest, guestState)
    getOrCreateSessionEntry(guestSession).guests.set(guest, guestState)
    const detachNavigation = attachGuestNavigationTracking(guest, guestState, {
      onRequireGuestReverify: () => requestGuestReverification(guestSession, guest),
      onRequireFence: () => {
        guestState.probeGeneration += 1
        guestState.reverifyRequested = false
        fenceTrackedGuest(guest, guestState)
      }
    })
    guest.once('destroyed', () => {
      detachNavigation()
      removeTrackedGuestFromSession(guestSession, guest)
    })
  } else {
    existing.appliedPolicy = null
  }
  requestGuestReverification(guestSession, guest)
}

/** Fence non-webview BrowserWindows (popups, offscreen pages) on proxied local profile sessions. */
export function ensureLocalBrowserWebRtcGuard(): void {
  ensureSystemReverifyListeners()
  if (nonWebviewGuardInstalled) {
    return
  }
  nonWebviewGuardInstalled = true
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') {
      syncLocalBrowserWebRtcPolicyForGuest(contents)
    }
  })
}
