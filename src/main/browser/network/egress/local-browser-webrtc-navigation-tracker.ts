import type { WebContents } from 'electron'
import {
  clearPendingSubframe,
  MAX_PENDING_SUBFRAME_URLS,
  normalizeHttpProbeUrl,
  normalizeSubframeProbeUrl,
  probeUrlsMatch,
  type TrackedGuestState
} from './local-browser-webrtc-probe-targets'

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
      state.lastVerifiedMainUrl = null
      state.lastVerifiedUrls = null
      callbacks.onRequireGuestReverify()
      return
    }
    const normalizedSubframe = normalizeSubframeProbeUrl(details.url)
    const nodeId = details.frame?.frameTreeNodeId
    if (!normalizedSubframe) {
      if (typeof nodeId === 'number' && state.pendingSubframeUrls.delete(nodeId)) {
        if (state.pendingSubframeUrls.size === 0) {
          state.subframeOverflow = false
        }
        if (state.appliedPolicy !== 'default') {
          callbacks.onRequireGuestReverify()
        }
      }
      return
    }
    if (typeof nodeId === 'number') {
      if (
        state.pendingSubframeUrls.has(nodeId) ||
        state.pendingSubframeUrls.size < MAX_PENDING_SUBFRAME_URLS
      ) {
        state.pendingSubframeUrls.set(nodeId, normalizedSubframe)
      } else {
        state.subframeOverflow = true
      }
    }
    state.lastVerifiedUrls = null
    callbacks.onRequireGuestReverify()
  }

  const onDidNavigate = (_event: Electron.Event, url: string): void => {
    state.pendingMainFrameUrl = null
    state.pendingSubframeUrls.clear()
    state.subframeOverflow = false
    const committed = normalizeHttpProbeUrl(url || guest.getURL())
    if (!committed) {
      state.lastVerifiedMainUrl = null
      state.lastVerifiedUrls = null
      callbacks.onRequireFence()
      return
    }
    if (committed !== state.lastVerifiedMainUrl || state.appliedPolicy !== 'default') {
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
    const { clearedUrl, prunedDead } = clearPendingSubframe(
      guest,
      state,
      frameProcessId,
      frameRoutingId
    )
    const normalized = normalizeSubframeProbeUrl(url)
    if (normalized && !state.lastVerifiedUrls?.has(normalized) && clearedUrl !== normalized) {
      callbacks.onRequireGuestReverify()
      return
    }
    if (
      state.appliedPolicy !== 'default' &&
      (prunedDead || (clearedUrl !== undefined && clearedUrl !== normalized))
    ) {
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
    const { clearedUrl, prunedDead } = clearPendingSubframe(
      guest,
      state,
      frameProcessId,
      frameRoutingId
    )
    if ((clearedUrl !== undefined || prunedDead) && state.appliedPolicy !== 'default') {
      callbacks.onRequireGuestReverify()
    }
  }

  guest.on('did-start-navigation', onNavigationStartOrRedirect)
  guest.on('did-redirect-navigation', onNavigationStartOrRedirect)
  guest.on('did-navigate', onDidNavigate)
  guest.on('did-frame-navigate', onDidFrameNavigate)
  guest.on('did-fail-load', onNavigationFail)
  guest.on('did-fail-provisional-load', onNavigationFail)

  return () => {
    guest.off('did-start-navigation', onNavigationStartOrRedirect)
    guest.off('did-redirect-navigation', onNavigationStartOrRedirect)
    guest.off('did-navigate', onDidNavigate)
    guest.off('did-frame-navigate', onDidFrameNavigate)
    guest.off('did-fail-load', onNavigationFail)
    guest.off('did-fail-provisional-load', onNavigationFail)
  }
}
