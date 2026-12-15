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
  type ActiveNativeProbe
} from './local-browser-webrtc-proxy-probe'
import {
  advanceSessionGeneration,
  applyBaselineFailureFence,
  canAdoptBaselineTimeoutProbe,
  clearBaselineProxiedState,
  clearFocusReverifyTimer,
  fenceAllTrackedGuests,
  fenceSessionForCooldownReverify,
  getOrCreateSessionEntry,
  getTrackedSessionEntries,
  getTrackedSessionEntry,
  getTrackedSessionKeys,
  hasOtherFencedGuest,
  isActiveEntry,
  isActiveGuest,
  pruneEmptySessionEntry,
  removeTrackedGuestFromSession,
  type TrackedSessionEntry
} from './local-browser-webrtc-session-store'

export {
  fenceSessionForCooldownReverify,
  getOrCreateSessionEntry,
  getTrackedSessionEntries,
  isLocalBrowserProfileSession,
  removeTrackedGuestFromSession,
  type TrackedSessionEntry
}

export const FOCUS_REVERIFY_COOLDOWN_MS = 3_000

function scheduleSessionVerification(
  entry: TrackedSessionEntry,
  options: { fence: boolean; now?: number }
): void {
  clearFocusReverifyTimer(entry)
  clearBaselineRecoveryCallback(entry.session)
  const directCandidate = isDirectLocalProfileSession(entry.session)
  if (options.fence) {
    fenceAllTrackedGuests(entry)
  }
  if (!isActiveEntry(entry)) {
    return
  }
  advanceSessionGeneration(entry)
  if (options.now !== undefined) {
    entry.lastSessionReverifyAt = options.now
  }
  entry.reverifyRequested = directCandidate
  entry.reverifyFencedOnly = !options.fence && !entry.probing
  if (directCandidate && !entry.probing) {
    void runSessionProxyVerification(entry)
  }
}

function clearAndRecoverBaselineFence(
  entry: TrackedSessionEntry,
  guest: WebContents,
  stillDirect: boolean,
  isSessionStale: () => boolean
): boolean {
  if (!stillDirect || isSessionStale() || !entry.baselineProxied) {
    return false
  }
  clearBaselineProxiedState(entry)
  clearBaselineRecoveryCallback(entry.session)
  if (hasOtherFencedGuest(entry, guest)) {
    scheduleSessionVerification(entry, { fence: false, now: performance.now() })
    return true
  }
  return false
}

function canContinueGuestLoop(
  entry: TrackedSessionEntry,
  guest: WebContents,
  state: TrackedGuestState
): boolean {
  return state.reverifyRequested && !entry.probing && isActiveGuest(entry, guest, state)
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
      if (
        !isActiveGuest(entry, guest, state) ||
        entry.probing ||
        !isDirectLocalProfileSession(entry.session)
      ) {
        if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        return
      }
      let sessionGen = entry.generation
      const guestGen = state.probeGeneration
      const isSessionStale = (): boolean =>
        !isActiveEntry(entry) || entry.probing || entry.generation !== sessionGen
      const isGuestStale = (): boolean =>
        isSessionStale() ||
        !isActiveGuest(entry, guest, state) ||
        state.probeGeneration !== guestGen
      const adoptBaselineDirect = (probe: ActiveNativeProbe): number | null => {
        if (!canAdoptBaselineTimeoutProbe(entry, probe)) {
          return null
        }
        sessionGen = entry.generation
        return sessionGen
      }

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
        target ? isGuestStale : isSessionStale,
        adoptBaselineDirect
      )
      if (outcome.kind === 'baseline-proxied' || outcome.kind === 'baseline-timeout') {
        if (!isSessionStale()) {
          applyBaselineFailureFence(
            entry,
            outcome.kind,
            true,
            outcome.kind === 'baseline-timeout' ? outcome.probe : null,
            () => requestSessionReverification(entry.session)
          )
        } else if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        return
      }
      if (outcome.kind === 'stale') {
        if (canContinueGuestLoop(entry, guest, state)) {
          continue
        }
        return
      }
      const stillDirect = isDirectLocalProfileSession(entry.session)
      if (outcome.kind === 'baseline-direct-stale' || !target || isGuestStale()) {
        if (!guest.isDestroyed()) {
          fenceTrackedGuest(guest, state)
        }
        if (clearAndRecoverBaselineFence(entry, guest, stillDirect, isSessionStale)) {
          return
        }
        if (canContinueGuestLoop(entry, guest, state)) {
          continue
        }
        return
      }
      applyVerifiedGuestTarget(guest, state, target, outcome.results, stillDirect)
      if (clearAndRecoverBaselineFence(entry, guest, stillDirect, isSessionStale)) {
        return
      }
    } while (state.reverifyRequested)
  } finally {
    state.probing = false
  }
}

async function runSessionProxyVerification(entry: TrackedSessionEntry): Promise<void> {
  entry.probing = true
  try {
    do {
      const fencedOnly = entry.reverifyFencedOnly
      entry.reverifyRequested = false
      entry.reverifyFencedOnly = false
      clearFocusReverifyTimer(entry)
      if (!isActiveEntry(entry)) {
        return
      }
      clearBaselineRecoveryCallback(entry.session)
      entry.lastSessionReverifyAt = performance.now()
      if (entry.guests.size === 0 || !isDirectLocalProfileSession(entry.session)) {
        clearBaselineProxiedState(entry)
        fenceAllTrackedGuests(entry)
        return
      }
      const capturedGeneration = entry.generation
      const isStale = (): boolean =>
        !isActiveEntry(entry) || entry.generation !== capturedGeneration
      const { snapshots, uniqueUrls } = collectSessionProbeSnapshots(entry.guests, fencedOnly)
      if (pruneEmptySessionEntry(entry)) {
        return
      }
      if (uniqueUrls.size === 0) {
        if (!fencedOnly) {
          fenceAllTrackedGuests(entry)
        }
        continue
      }
      const outcome = await probeBaselineAndUrls(
        entry.session,
        uniqueUrls,
        capturedGeneration,
        isStale
      )
      if (outcome.kind === 'stale' || outcome.kind === 'baseline-direct-stale' || isStale()) {
        if (!isActiveEntry(entry)) {
          return
        }
        continue
      }
      if (outcome.kind === 'baseline-proxied' || outcome.kind === 'baseline-timeout') {
        applyBaselineFailureFence(
          entry,
          outcome.kind,
          !entry.reverifyRequested,
          outcome.kind === 'baseline-timeout' ? outcome.probe : null,
          () => requestSessionReverification(entry.session)
        )
        continue
      }
      clearBaselineProxiedState(entry)
      applySessionProbeSnapshots(
        entry.guests,
        snapshots,
        outcome.results,
        isDirectLocalProfileSession(entry.session),
        fencedOnly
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
  if (entry) {
    scheduleSessionVerification(entry, { fence: true, now: performance.now() })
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

export function reverifyOrInvalidateSessionEntry(entry: TrackedSessionEntry, now?: number): void {
  if (!isActiveEntry(entry) || pruneEmptySessionEntry(entry)) {
    return
  }
  if (entry.probing) {
    scheduleSessionVerification(entry, { fence: true, now })
    return
  }
  requestSessionReverification(entry.session)
}
