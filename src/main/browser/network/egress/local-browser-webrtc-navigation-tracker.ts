import { webFrameMain, type WebContents } from 'electron'
import {
  MAX_PENDING_SUBFRAME_URLS,
  normalizeHttpProbeUrl,
  pruneDeadPendingSubframes,
  resolveSubframeProbeUrl,
  type TrackedGuestState
} from './local-browser-webrtc-probe-targets'

function probeUrlsMatch(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const normalizedA = normalizeHttpProbeUrl(a)
  return normalizedA !== null && normalizedA === normalizeHttpProbeUrl(b)
}

function clearPendingSubframe(
  guest: WebContents,
  state: TrackedGuestState,
  frameProcessId: number,
  frameRoutingId: number
): {
  clearedUrl: string | null | undefined
  hadPending: boolean
  prunedDead: boolean
  committedOrigin: string | undefined
} {
  const committedFrame = webFrameMain?.fromId?.(frameProcessId, frameRoutingId)
  const nodeId = committedFrame?.frameTreeNodeId
  let clearedUrl: string | null | undefined
  let hadPending = false
  if (typeof nodeId === 'number' && state.pendingSubframeUrls.has(nodeId)) {
    clearedUrl = state.pendingSubframeUrls.get(nodeId)
    hadPending = true
    state.pendingSubframeUrls.delete(nodeId)
  }
  const prunedDead = pruneDeadPendingSubframes(guest, state)
  return { clearedUrl, hadPending, prunedDead, committedOrigin: committedFrame?.origin }
}

export function attachGuestNavigationTracking(
  guest: WebContents,
  state: TrackedGuestState,
  callbacks: {
    onRequireGuestReverify: () => void
    onRequireFence: () => void
  }
): () => void {
  const onNavigationStartOrRedirect = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isSameDocument) {
      return
    }
    if (details.isMainFrame) {
      state.pendingMainFrameUrl = details.url || null
      state.pendingSubframeUrls.clear()
      state.subframeOverflow = false
      state.opaqueSubframeFenced = false
      state.lastVerifiedMainUrl = null
      state.lastProbedMainUrl = null
      state.lastVerifiedUrls = null
      callbacks.onRequireGuestReverify()
      return
    }
    const resolvedSubframe = resolveSubframeProbeUrl(details.url, details.frame?.origin)
    const nodeId = details.frame?.frameTreeNodeId
    if (typeof nodeId === 'number') {
      if (
        state.pendingSubframeUrls.has(nodeId) ||
        state.pendingSubframeUrls.size < MAX_PENDING_SUBFRAME_URLS
      ) {
        state.pendingSubframeUrls.set(nodeId, resolvedSubframe)
      } else {
        state.subframeOverflow = true
      }
    } else {
      // Unidentifiable subframe start (missing frameTreeNodeId): fail closed until load completes.
      state.subframeOverflow = true
    }
    state.lastVerifiedUrls = null
    if (!resolvedSubframe) {
      state.opaqueSubframeFenced = true
      callbacks.onRequireFence()
      return
    }
    if (state.subframeOverflow) {
      callbacks.onRequireFence()
      return
    }
    callbacks.onRequireGuestReverify()
  }

  const onDidNavigate = (_event: Electron.Event, url: string): void => {
    state.pendingMainFrameUrl = null
    state.pendingSubframeUrls.clear()
    state.subframeOverflow = false
    state.opaqueSubframeFenced = false
    const committed = normalizeHttpProbeUrl(url || guest.getURL())
    if (!committed) {
      state.lastVerifiedMainUrl = null
      state.lastProbedMainUrl = null
      state.lastVerifiedUrls = null
      callbacks.onRequireFence()
      return
    }
    if (committed !== state.lastVerifiedMainUrl || state.appliedPolicy !== 'default') {
      callbacks.onRequireGuestReverify()
    }
  }

  const onDidNavigateInPage = (
    _event: Electron.Event,
    url: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      const normalized = normalizeHttpProbeUrl(url || guest.getURL())
      if (!normalized) {
        state.lastVerifiedMainUrl = null
        state.lastProbedMainUrl = null
        state.lastVerifiedUrls = null
        callbacks.onRequireFence()
        return
      }
      if (normalized !== state.lastVerifiedMainUrl && normalized !== state.lastProbedMainUrl) {
        state.lastProbedMainUrl = normalized
        callbacks.onRequireGuestReverify()
      }
      return
    }
    const frameOrigin = webFrameMain?.fromId?.(frameProcessId, frameRoutingId)?.origin
    const resolved = resolveSubframeProbeUrl(url, frameOrigin)
    if (!resolved) {
      state.lastVerifiedUrls = null
      callbacks.onRequireGuestReverify()
      return
    }
    if (!state.lastVerifiedUrls?.has(resolved)) {
      callbacks.onRequireGuestReverify()
    }
  }

  const onDidFrameNavigate = (
    _event: Electron.Event,
    url: string,
    _httpResponseCode: number,
    _httpStatusText: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      return
    }
    const { clearedUrl, hadPending, prunedDead, committedOrigin } = clearPendingSubframe(
      guest,
      state,
      frameProcessId,
      frameRoutingId
    )
    const resolved = resolveSubframeProbeUrl(url, committedOrigin)
    if (!resolved) {
      state.lastVerifiedUrls = null
      callbacks.onRequireGuestReverify()
      return
    }
    if (!state.lastVerifiedUrls?.has(resolved) && clearedUrl !== resolved) {
      callbacks.onRequireGuestReverify()
      return
    }
    if (state.appliedPolicy !== 'default' && (prunedDead || hadPending)) {
      callbacks.onRequireGuestReverify()
    }
  }

  const onNavigationFail = (
    _event: Electron.Event,
    _errorCode: number,
    _errorDescription: string,
    validatedUrl: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      if (
        state.pendingMainFrameUrl !== null &&
        (!validatedUrl || probeUrlsMatch(state.pendingMainFrameUrl, validatedUrl))
      ) {
        state.pendingMainFrameUrl = null
        callbacks.onRequireGuestReverify()
      }
      return
    }
    const { hadPending, prunedDead } = clearPendingSubframe(
      guest,
      state,
      frameProcessId,
      frameRoutingId
    )
    if ((hadPending || prunedDead) && state.appliedPolicy !== 'default') {
      callbacks.onRequireGuestReverify()
    }
  }

  const onDidStopLoading = (): void => {
    if (guest.isLoading?.()) {
      return
    }
    const hadPendingState =
      state.pendingMainFrameUrl !== null ||
      state.pendingSubframeUrls.size > 0 ||
      state.subframeOverflow ||
      state.opaqueSubframeFenced
    if (!hadPendingState) {
      return
    }
    state.pendingMainFrameUrl = null
    state.pendingSubframeUrls.clear()
    state.subframeOverflow = false
    state.opaqueSubframeFenced = false
    if (state.appliedPolicy !== 'default') {
      callbacks.onRequireGuestReverify()
    }
  }

  guest.on('did-start-navigation', onNavigationStartOrRedirect)
  guest.on('did-redirect-navigation', onNavigationStartOrRedirect)
  guest.on('did-navigate', onDidNavigate)
  guest.on('did-navigate-in-page', onDidNavigateInPage)
  guest.on('did-frame-navigate', onDidFrameNavigate)
  guest.on('did-fail-load', onNavigationFail)
  guest.on('did-fail-provisional-load', onNavigationFail)
  guest.on('did-stop-loading', onDidStopLoading)

  return () => {
    guest.off('did-start-navigation', onNavigationStartOrRedirect)
    guest.off('did-redirect-navigation', onNavigationStartOrRedirect)
    guest.off('did-navigate', onDidNavigate)
    guest.off('did-navigate-in-page', onDidNavigateInPage)
    guest.off('did-frame-navigate', onDidFrameNavigate)
    guest.off('did-fail-load', onNavigationFail)
    guest.off('did-fail-provisional-load', onNavigationFail)
    guest.off('did-stop-loading', onDidStopLoading)
  }
}
