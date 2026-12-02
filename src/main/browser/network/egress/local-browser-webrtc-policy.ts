import { app, powerMonitor, type Session, type WebContents } from 'electron'
import type { ProxySession } from '../../../network/electron-default-proxy-session'
import { isProxySessionDirect } from '../../../network/proxy-settings'
import { onProxySessionReadinessChanged } from '../../../network/proxy-session-readiness-listeners'
import { localSshBrowserPartitionForSession } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { attachGuestNavigationTracking } from './local-browser-webrtc-navigation-tracker'
import {
  applyVerifiedGuestTarget,
  collectGuestProbeTarget,
  collectSessionProbeSnapshots,
  createTrackedGuestState,
  fenceTrackedGuest,
  probeBaselineAndUrls,
  type TrackedGuestState
} from './local-browser-webrtc-probe-targets'

type TrackedSessionEntry = {
  session: Session
  guests: Map<WebContents, TrackedGuestState>
  generation: number
  probing: boolean
  reverifyRequested: boolean
}

const trackedGuestsBySession = new Map<ProxySession, TrackedSessionEntry>()
const trackedGuestStates = new WeakMap<WebContents, TrackedGuestState>()

let nonWebviewGuardInstalled = false
let systemReverifyListenersInstalled = false

function isLocalBrowserProfileSession(candidate: Session): boolean {
  return (
    browserRouteSessionRegistry.getPartitionForSession(candidate) === null &&
    localSshBrowserPartitionForSession(candidate) === null &&
    browserSessionRegistry.profileIdForSession(candidate) !== null
  )
}

function isDirectLocalProfileSession(sess: Session): boolean {
  return isLocalBrowserProfileSession(sess) && isProxySessionDirect(sess)
}

function isActiveEntry(entry: TrackedSessionEntry): boolean {
  return trackedGuestsBySession.get(entry.session) === entry
}

function isActiveGuest(
  entry: TrackedSessionEntry,
  guest: WebContents,
  state: TrackedGuestState
): boolean {
  return isActiveEntry(entry) && entry.guests.get(guest) === state && !guest.isDestroyed()
}

function pruneEmptySessionEntry(entry: TrackedSessionEntry): boolean {
  if (entry.guests.size > 0) {
    return false
  }
  if (isActiveEntry(entry)) {
    trackedGuestsBySession.delete(entry.session)
  }
  return true
}

function fenceAllTrackedGuests(entry: TrackedSessionEntry): void {
  for (const [guest, state] of entry.guests) {
    if (guest.isDestroyed()) {
      entry.guests.delete(guest)
      continue
    }
    fenceTrackedGuest(guest, state)
  }
  pruneEmptySessionEntry(entry)
}

async function runGuestProxyVerification(
  entry: TrackedSessionEntry,
  guest: WebContents,
  state: TrackedGuestState
): Promise<void> {
  state.probing = true
  try {
    do {
      state.reverifyRequested = false
      const valid =
        isActiveGuest(entry, guest, state) &&
        !entry.probing &&
        isDirectLocalProfileSession(entry.session)
      if (!valid) {
        if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        return
      }
      const sessionGen = entry.generation
      const guestGen = state.probeGeneration
      const isStale = (): boolean =>
        !isActiveGuest(entry, guest, state) ||
        entry.probing ||
        entry.generation !== sessionGen ||
        state.probeGeneration !== guestGen

      const target = collectGuestProbeTarget(guest, state)
      if (!target) {
        fenceTrackedGuest(guest, state)
        continue
      }
      const outcome = await probeBaselineAndUrls(entry.session, target.urls, isStale)
      if (outcome === 'stale' || isStale()) {
        if (state.reverifyRequested && !entry.probing && isActiveEntry(entry)) {
          continue
        }
        return
      }
      if (outcome === 'baseline-proxied') {
        // OS proxy turned on mid-session: fence every tracked guest in the session immediately.
        entry.generation += 1
        fenceAllTrackedGuests(entry)
        return
      }
      applyVerifiedGuestTarget(
        guest,
        state,
        target,
        outcome,
        isDirectLocalProfileSession(entry.session)
      )
    } while (state.reverifyRequested)
  } finally {
    state.probing = false
  }
}

async function runSessionProxyVerification(entry: TrackedSessionEntry): Promise<void> {
  entry.probing = true
  try {
    do {
      entry.reverifyRequested = false
      if (
        !isActiveEntry(entry) ||
        entry.guests.size === 0 ||
        !isDirectLocalProfileSession(entry.session)
      ) {
        fenceAllTrackedGuests(entry)
        return
      }
      const capturedGeneration = entry.generation
      const isStale = (): boolean =>
        !isActiveEntry(entry) || entry.generation !== capturedGeneration

      const { snapshots, uniqueUrls } = collectSessionProbeSnapshots(entry.guests)
      if (pruneEmptySessionEntry(entry)) {
        return
      }
      if (uniqueUrls.size === 0) {
        fenceAllTrackedGuests(entry)
        continue
      }
      const outcome = await probeBaselineAndUrls(entry.session, uniqueUrls, isStale)
      if (outcome === 'stale' || isStale()) {
        if (!isActiveEntry(entry)) {
          return
        }
        continue
      }
      if (outcome === 'baseline-proxied') {
        fenceAllTrackedGuests(entry)
        continue
      }
      const stillDirect = isDirectLocalProfileSession(entry.session)
      for (const [guest, state] of entry.guests) {
        if (guest.isDestroyed()) {
          entry.guests.delete(guest)
          continue
        }
        const snapshot = snapshots.get(guest)
        if (!snapshot || state.probeGeneration !== snapshot.guestGen) {
          fenceTrackedGuest(guest, state)
          continue
        }
        applyVerifiedGuestTarget(guest, state, snapshot.target, outcome, stillDirect)
      }
    } while (!pruneEmptySessionEntry(entry) && entry.reverifyRequested)
  } finally {
    entry.probing = false
    if (!pruneEmptySessionEntry(entry) && isActiveEntry(entry)) {
      for (const [guest, state] of entry.guests) {
        if (!guest.isDestroyed() && state.reverifyRequested && !state.probing) {
          void runGuestProxyVerification(entry, guest, state)
        }
      }
    }
  }
}

function getOrCreateSessionEntry(guestSession: Session): TrackedSessionEntry {
  let entry = trackedGuestsBySession.get(guestSession)
  if (!entry) {
    entry = {
      session: guestSession,
      guests: new Map(),
      generation: 0,
      probing: false,
      reverifyRequested: false
    }
    trackedGuestsBySession.set(guestSession, entry)
  }
  return entry
}

function requestSessionReverification(proxySession: ProxySession): void {
  const entry = trackedGuestsBySession.get(proxySession)
  if (!entry) {
    return
  }
  const directCandidate = isDirectLocalProfileSession(entry.session)
  fenceAllTrackedGuests(entry)
  if (!isActiveEntry(entry)) {
    return
  }
  entry.generation += 1
  entry.reverifyRequested = directCandidate
  if (directCandidate && !entry.probing) {
    void runSessionProxyVerification(entry)
  }
}

function requestGuestReverification(proxySession: ProxySession, guest: WebContents): void {
  const entry = trackedGuestsBySession.get(proxySession)
  const state = entry?.guests.get(guest)
  if (!entry || !state || guest.isDestroyed()) {
    return
  }
  fenceTrackedGuest(guest, state)
  state.probeGeneration += 1
  const directCandidate = isDirectLocalProfileSession(entry.session)
  state.reverifyRequested = directCandidate
  if (directCandidate && !entry.probing && !state.probing) {
    void runGuestProxyVerification(entry, guest, state)
  }
}

/** Fence and re-verify all tracked local profile guests after focus, wake, unlock, or network return. */
export function reverifyLocalBrowserWebRtcPolicies(): void {
  for (const proxySession of trackedGuestsBySession.keys()) {
    requestSessionReverification(proxySession)
  }
}

function ensureSystemReverifyListeners(): void {
  if (systemReverifyListenersInstalled) {
    return
  }
  systemReverifyListenersInstalled = true
  app.on('browser-window-focus', reverifyLocalBrowserWebRtcPolicies)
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
      const current = trackedGuestsBySession.get(guestSession)
      if (current) {
        current.guests.delete(guest)
        pruneEmptySessionEntry(current)
      }
    })
  } else {
    existing.appliedPolicy = null
  }
  requestSessionReverification(guestSession)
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
