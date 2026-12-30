import type { Session, WebContents } from 'electron'
import type { ProxySession } from '../../../network/electron-default-proxy-session'
import { fenceTrackedGuests, type TrackedGuestState } from './local-browser-webrtc-probe-targets'
import {
  clearBaselineRecoveryCallback,
  isDirectLocalProfileSession,
  setBaselineRecoveryCallback,
  type ActiveNativeProbe
} from './local-browser-webrtc-proxy-probe'

export type TrackedSessionEntry = {
  session: Session
  guests: Map<WebContents, TrackedGuestState>
  generation: number
  probing: boolean
  reverifyRequested: boolean
  reverifyFencedOnly: boolean
  baselineProxied: boolean
  baselineTimeoutProbe: ActiveNativeProbe | null
  baselineTimeoutGeneration: number | null
  lastSessionReverifyAt: number | null
  focusReverifyTimer: ReturnType<typeof setTimeout> | null
}

const trackedGuestsBySession = new Map<ProxySession, TrackedSessionEntry>()
let nextSessionGeneration = 1

export function allocateSessionGeneration(): number {
  return nextSessionGeneration++
}

export function advanceSessionGeneration(entry: TrackedSessionEntry): number {
  entry.generation = allocateSessionGeneration()
  entry.baselineTimeoutProbe = null
  entry.baselineTimeoutGeneration = null
  return entry.generation
}

export function clearBaselineProxiedState(entry: TrackedSessionEntry): void {
  entry.baselineProxied = false
  entry.baselineTimeoutProbe = null
  entry.baselineTimeoutGeneration = null
}

export function hasOtherFencedGuest(
  entry: TrackedSessionEntry,
  excludeGuest?: WebContents
): boolean {
  for (const [guest, state] of entry.guests) {
    if (guest !== excludeGuest && !guest.isDestroyed() && state.appliedPolicy !== 'default') {
      return true
    }
  }
  return false
}

export function canAdoptBaselineTimeoutProbe(
  entry: TrackedSessionEntry,
  probe: ActiveNativeProbe
): boolean {
  return (
    isActiveEntry(entry) &&
    !entry.probing &&
    entry.baselineTimeoutProbe === probe &&
    entry.baselineTimeoutGeneration !== null &&
    entry.generation === entry.baselineTimeoutGeneration
  )
}

export function isActiveEntry(entry: TrackedSessionEntry): boolean {
  return trackedGuestsBySession.get(entry.session) === entry
}

export function isActiveGuest(
  entry: TrackedSessionEntry,
  guest: WebContents,
  state: TrackedGuestState
): boolean {
  return isActiveEntry(entry) && entry.guests.get(guest) === state && !guest.isDestroyed()
}

export function clearFocusReverifyTimer(entry: TrackedSessionEntry): void {
  if (entry.focusReverifyTimer !== null) {
    clearTimeout(entry.focusReverifyTimer)
    entry.focusReverifyTimer = null
  }
}

export function pruneEmptySessionEntry(entry: TrackedSessionEntry): boolean {
  if (entry.guests.size > 0) {
    return false
  }
  clearFocusReverifyTimer(entry)
  if (isActiveEntry(entry)) {
    clearBaselineRecoveryCallback(entry.session)
    trackedGuestsBySession.delete(entry.session)
  }
  return true
}

export function fenceAllTrackedGuests(entry: TrackedSessionEntry): void {
  fenceTrackedGuests(entry.guests)
  pruneEmptySessionEntry(entry)
}

export function getTrackedSessionEntry(
  proxySession: ProxySession
): TrackedSessionEntry | undefined {
  return trackedGuestsBySession.get(proxySession)
}

export function getOrCreateSessionEntry(guestSession: Session): TrackedSessionEntry {
  let entry = trackedGuestsBySession.get(guestSession)
  if (!entry) {
    entry = {
      session: guestSession,
      guests: new Map(),
      generation: allocateSessionGeneration(),
      probing: false,
      reverifyRequested: false,
      reverifyFencedOnly: false,
      baselineProxied: false,
      baselineTimeoutProbe: null,
      baselineTimeoutGeneration: null,
      lastSessionReverifyAt: null,
      focusReverifyTimer: null
    }
    trackedGuestsBySession.set(guestSession, entry)
  }
  return entry
}

export function removeTrackedGuestFromSession(guestSession: Session, guest: WebContents): void {
  const current = trackedGuestsBySession.get(guestSession)
  if (current) {
    current.guests.delete(guest)
    pruneEmptySessionEntry(current)
  }
}

export function getTrackedSessionKeys(): IterableIterator<ProxySession> {
  return trackedGuestsBySession.keys()
}

export function getTrackedSessionEntries(): IterableIterator<TrackedSessionEntry> {
  return trackedGuestsBySession.values()
}

export function fenceSessionForCooldownReverify(entry: TrackedSessionEntry): boolean {
  if (!isActiveEntry(entry)) {
    return false
  }
  fenceAllTrackedGuests(entry)
  if (!isActiveEntry(entry)) {
    return false
  }
  advanceSessionGeneration(entry)
  return isDirectLocalProfileSession(entry.session)
}

export function applyBaselineFailureFence(
  entry: TrackedSessionEntry,
  outcome: 'baseline-proxied' | 'baseline-timeout',
  scheduleRecovery: boolean,
  baselineProbe: ActiveNativeProbe | null,
  onRecover: () => void
): void {
  const fencedGeneration = advanceSessionGeneration(entry)
  entry.baselineProxied = true
  fenceAllTrackedGuests(entry)
  if (outcome === 'baseline-timeout' && scheduleRecovery && isActiveEntry(entry)) {
    entry.baselineTimeoutProbe = baselineProbe
    entry.baselineTimeoutGeneration = fencedGeneration
    setBaselineRecoveryCallback(
      entry.session,
      () => {
        if (
          isActiveEntry(entry) &&
          entry.baselineProxied &&
          !entry.probing &&
          entry.generation === fencedGeneration &&
          isDirectLocalProfileSession(entry.session)
        ) {
          onRecover()
        }
      },
      baselineProbe
    )
  } else {
    clearBaselineRecoveryCallback(entry.session)
  }
}
