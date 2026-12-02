import type { Session, WebContents } from 'electron'
import type { ProxySession } from '../../../network/electron-default-proxy-session'
import {
  applySessionProbeSnapshots,
  applyVerifiedGuestTarget,
  collectGuestProbeTarget,
  collectSessionProbeSnapshots,
  fenceTrackedGuest,
  fenceTrackedGuests,
  type TrackedGuestState
} from './local-browser-webrtc-probe-targets'
import {
  isDirectLocalProfileSession,
  isLocalBrowserProfileSession,
  probeBaselineAndUrls
} from './local-browser-webrtc-proxy-probe'

export { isLocalBrowserProfileSession }

export const FOCUS_REVERIFY_COOLDOWN_MS = 3_000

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

function clearFocusReverifyTimer(entry: TrackedSessionEntry): void {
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
    trackedGuestsBySession.delete(entry.session)
  }
  return true
}

function fenceAllTrackedGuests(entry: TrackedSessionEntry): void {
  fenceTrackedGuests(entry.guests)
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
      const checkBaseline = state.baselineCheckRequested
      state.baselineCheckRequested = false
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
      const isSessionStale = (): boolean =>
        !isActiveEntry(entry) || entry.probing || entry.generation !== sessionGen
      const isGuestStale = (): boolean =>
        isSessionStale() ||
        !isActiveGuest(entry, guest, state) ||
        state.probeGeneration !== guestGen

      const target = collectGuestProbeTarget(guest, state)
      if (!target) {
        fenceTrackedGuest(guest, state)
        if (!checkBaseline) {
          continue
        }
      }
      const outcome = await probeBaselineAndUrls(
        entry.session,
        target ? target.urls : [],
        sessionGen,
        isSessionStale,
        target ? isGuestStale : isSessionStale
      )
      if (outcome === 'baseline-proxied') {
        if (!isSessionStale()) {
          // OS proxy turned on mid-session: fence every tracked guest in the session immediately.
          entry.generation += 1
          entry.baselineProxied = true
          fenceAllTrackedGuests(entry)
        }
        return
      }
      if (outcome === 'baseline-timeout') {
        // Transient timeout on one guest probe fails that guest closed without dropping direct siblings.
        if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        continue
      }
      if (outcome === 'stale') {
        if (state.reverifyRequested && !entry.probing && isActiveGuest(entry, guest, state)) {
          continue
        }
        return
      }
      const stillDirect = isDirectLocalProfileSession(entry.session)
      if (stillDirect && entry.baselineProxied) {
        entry.baselineProxied = false
        if (entry.guests.size > 1) {
          requestSessionReverification(entry.session)
          return
        }
      }
      if (!target || isGuestStale()) {
        if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        if (state.reverifyRequested && !entry.probing && isActiveGuest(entry, guest, state)) {
          continue
        }
        return
      }
      applyVerifiedGuestTarget(guest, state, target, outcome, stillDirect)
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
      entry.lastSessionReverifyAt = performance.now()
      if (
        !isActiveEntry(entry) ||
        entry.guests.size === 0 ||
        !isDirectLocalProfileSession(entry.session)
      ) {
        entry.baselineProxied = false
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
      const outcome = await probeBaselineAndUrls(
        entry.session,
        uniqueUrls,
        capturedGeneration,
        isStale
      )
      if (outcome === 'stale' || isStale()) {
        if (!isActiveEntry(entry)) {
          return
        }
        continue
      }
      if (outcome === 'baseline-proxied' || outcome === 'baseline-timeout') {
        entry.baselineProxied = true
        fenceAllTrackedGuests(entry)
        continue
      }
      entry.baselineProxied = false
      applySessionProbeSnapshots(
        entry.guests,
        snapshots,
        outcome,
        isDirectLocalProfileSession(entry.session)
      )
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

export function getOrCreateSessionEntry(guestSession: Session): TrackedSessionEntry {
  let entry = trackedGuestsBySession.get(guestSession)
  if (!entry) {
    entry = {
      session: guestSession,
      guests: new Map(),
      generation: 0,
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

export function requestSessionReverification(proxySession: ProxySession): void {
  const entry = trackedGuestsBySession.get(proxySession)
  if (!entry) {
    return
  }
  clearFocusReverifyTimer(entry)
  const directCandidate = isDirectLocalProfileSession(entry.session)
  fenceAllTrackedGuests(entry)
  if (!isActiveEntry(entry)) {
    return
  }
  entry.generation += 1
  entry.lastSessionReverifyAt = performance.now()
  entry.reverifyRequested = directCandidate
  if (directCandidate && !entry.probing) {
    void runSessionProxyVerification(entry)
  }
}

export function requestGuestReverification(
  proxySession: ProxySession,
  guest: WebContents,
  options?: { checkBaseline?: boolean }
): void {
  const entry = trackedGuestsBySession.get(proxySession)
  const state = entry?.guests.get(guest)
  if (!entry || !state || guest.isDestroyed()) {
    return
  }
  fenceTrackedGuest(guest, state)
  state.probeGeneration += 1
  const directCandidate = isDirectLocalProfileSession(entry.session)
  state.reverifyRequested = directCandidate
  if (options?.checkBaseline && directCandidate) {
    state.baselineCheckRequested = true
  }
  if (directCandidate && !entry.probing && !state.probing) {
    void runGuestProxyVerification(entry, guest, state)
  }
}

export function reverifyAllTrackedSessions(): void {
  for (const proxySession of trackedGuestsBySession.keys()) {
    requestSessionReverification(proxySession)
  }
}

export function getTrackedSessionEntries(): IterableIterator<TrackedSessionEntry> {
  return trackedGuestsBySession.values()
}

export function reverifyOrInvalidateSessionEntry(entry: TrackedSessionEntry, now?: number): void {
  if (!isActiveEntry(entry) || pruneEmptySessionEntry(entry)) {
    return
  }
  if (entry.probing) {
    clearFocusReverifyTimer(entry)
    entry.generation += 1
    if (now !== undefined) {
      entry.lastSessionReverifyAt = now
    }
    entry.reverifyRequested = isDirectLocalProfileSession(entry.session)
    return
  }
  requestSessionReverification(entry.session)
}
