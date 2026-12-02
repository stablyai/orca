import type { WebContents } from 'electron'
import type { ProxySession } from '../../../network/electron-default-proxy-session'
import {
  applySessionProbeSnapshots,
  applyVerifiedGuestTarget,
  collectGuestProbeTarget,
  collectSessionProbeSnapshots,
  fenceTrackedGuest,
  type TrackedGuestState
} from './local-browser-webrtc-probe-targets'
import {
  clearBaselineRecoveryCallback,
  isDirectLocalProfileSession,
  isLocalBrowserProfileSession,
  probeBaselineAndUrls,
  setBaselineRecoveryCallback
} from './local-browser-webrtc-proxy-probe'
import {
  allocateSessionGeneration,
  clearFocusReverifyTimer,
  fenceAllTrackedGuests,
  getOrCreateSessionEntry,
  getTrackedSessionEntries,
  getTrackedSessionEntry,
  getTrackedSessionKeys,
  isActiveEntry,
  isActiveGuest,
  pruneEmptySessionEntry,
  removeTrackedGuestFromSession,
  type TrackedSessionEntry
} from './local-browser-webrtc-session-store'

export {
  getOrCreateSessionEntry,
  getTrackedSessionEntries,
  isLocalBrowserProfileSession,
  removeTrackedGuestFromSession,
  type TrackedSessionEntry
}

export const FOCUS_REVERIFY_COOLDOWN_MS = 3_000

function scheduleBaselineTimeoutRecovery(
  entry: TrackedSessionEntry,
  fencedGeneration: number
): void {
  setBaselineRecoveryCallback(entry.session, () => {
    if (
      isActiveEntry(entry) &&
      entry.baselineProxied &&
      !entry.probing &&
      entry.generation === fencedGeneration &&
      isDirectLocalProfileSession(entry.session)
    ) {
      requestSessionReverification(entry.session)
    }
  })
}

function handleBaselineFailure(
  entry: TrackedSessionEntry,
  outcome: 'baseline-proxied' | 'baseline-timeout',
  scheduleRecovery: boolean
): void {
  entry.generation = allocateSessionGeneration()
  entry.baselineProxied = true
  const fencedGeneration = entry.generation
  fenceAllTrackedGuests(entry)
  if (outcome === 'baseline-timeout' && scheduleRecovery && isActiveEntry(entry)) {
    scheduleBaselineTimeoutRecovery(entry, fencedGeneration)
  } else {
    clearBaselineRecoveryCallback(entry.session)
  }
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
      if (outcome === 'baseline-proxied' || outcome === 'baseline-timeout') {
        if (!isSessionStale()) {
          // OS proxy turned on or baseline timed out: fail closed for every tracked guest in the session.
          handleBaselineFailure(entry, outcome, true)
        } else if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        return
      }
      if (outcome === 'stale') {
        if (state.reverifyRequested && !entry.probing && isActiveGuest(entry, guest, state)) {
          continue
        }
        return
      }
      const stillDirect = isDirectLocalProfileSession(entry.session)
      if (stillDirect && !isSessionStale() && entry.baselineProxied) {
        entry.baselineProxied = false
        clearBaselineRecoveryCallback(entry.session)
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
      clearFocusReverifyTimer(entry)
      if (!isActiveEntry(entry)) {
        return
      }
      clearBaselineRecoveryCallback(entry.session)
      entry.lastSessionReverifyAt = performance.now()
      if (entry.guests.size === 0 || !isDirectLocalProfileSession(entry.session)) {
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
        handleBaselineFailure(entry, outcome, !entry.reverifyRequested)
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

export function requestSessionReverification(proxySession: ProxySession): void {
  const entry = getTrackedSessionEntry(proxySession)
  if (!entry) {
    return
  }
  clearFocusReverifyTimer(entry)
  clearBaselineRecoveryCallback(entry.session)
  const directCandidate = isDirectLocalProfileSession(entry.session)
  fenceAllTrackedGuests(entry)
  if (!isActiveEntry(entry)) {
    return
  }
  entry.generation = allocateSessionGeneration()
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
  const entry = getTrackedSessionEntry(proxySession)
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
  for (const proxySession of getTrackedSessionKeys()) {
    requestSessionReverification(proxySession)
  }
}

export function fenceSessionForCooldownReverify(entry: TrackedSessionEntry): boolean {
  if (!isActiveEntry(entry)) {
    return false
  }
  fenceAllTrackedGuests(entry)
  if (!isActiveEntry(entry)) {
    return false
  }
  entry.generation = allocateSessionGeneration()
  return isDirectLocalProfileSession(entry.session)
}

export function reverifyOrInvalidateSessionEntry(entry: TrackedSessionEntry, now?: number): void {
  if (!isActiveEntry(entry) || pruneEmptySessionEntry(entry)) {
    return
  }
  if (entry.probing) {
    clearFocusReverifyTimer(entry)
    clearBaselineRecoveryCallback(entry.session)
    fenceAllTrackedGuests(entry)
    if (!isActiveEntry(entry)) {
      return
    }
    entry.generation = allocateSessionGeneration()
    if (now !== undefined) {
      entry.lastSessionReverifyAt = now
    }
    entry.reverifyRequested = isDirectLocalProfileSession(entry.session)
    return
  }
  requestSessionReverification(entry.session)
}
