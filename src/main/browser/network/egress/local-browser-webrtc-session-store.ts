import type { Session, WebContents } from 'electron'
import type { ProxySession } from '../../../network/electron-default-proxy-session'
import { fenceTrackedGuests, type TrackedGuestState } from './local-browser-webrtc-probe-targets'
import { clearBaselineRecoveryCallback } from './local-browser-webrtc-proxy-probe'

export type TrackedSessionEntry = {
  session: Session
  guests: Map<WebContents, TrackedGuestState>
  generation: number
  probing: boolean
  reverifyRequested: boolean
  baselineProxied: boolean
  lastSessionReverifyAt: number | null
  focusReverifyTimer: ReturnType<typeof setTimeout> | null
}

const trackedGuestsBySession = new Map<ProxySession, TrackedSessionEntry>()
let nextSessionGeneration = 1

export function allocateSessionGeneration(): number {
  return nextSessionGeneration++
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
      baselineProxied: false,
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
