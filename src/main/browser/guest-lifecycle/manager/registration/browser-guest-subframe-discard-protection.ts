import { randomUUID } from 'node:crypto'
import { BROWSER_GUEST_PROTECTION_CHALLENGE } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { readBrowserGuestCurrentFormDataCount } from './browser-page-state-form-data'
import {
  applySubframeReportPayload,
  belongsToGuest,
  clearSubframeChallenges,
  createSubframeFrameIndex,
  createSubframeState,
  pruneUnansweredAndFindMinAttempts,
  readChildFrames,
  readSubframesDiscardProtection,
  shouldChallengeSubframe,
  type SubframeProtection
} from './browser-guest-subframe-tree'

export { readSubframesDiscardProtection, type SubframeProtection }

const CHALLENGE_RETRY_DELAYS_MS = [250, 1_000, 3_000] as const
const PUBLISH_COALESCE_MS = 16
const DETACH_RECHECK_DELAY_MS = 50

export function createSubframeProtectionController(args: {
  guest: Electron.WebContents
  isGuestBlocked: () => boolean
  getSubframes: () => WeakMap<Electron.WebFrameMain, SubframeProtection>
  markFallbackPost: () => void
  publish: () => void
}) {
  const { guest, isGuestBlocked, getSubframes, markFallbackPost, publish } = args
  const frames = createSubframeFrameIndex(guest, getSubframes)
  let disposed = false
  let publishTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let detachTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    clearTimeout(publishTimer ?? undefined)
    clearTimeout(retryTimer ?? undefined)
    clearTimeout(detachTimer ?? undefined)
    publishTimer = retryTimer = detachTimer = null
  }
  const schedulePublish = (): void => {
    if (publishTimer !== null || disposed) {
      return
    }
    publishTimer = setTimeout(() => {
      publishTimer = null
      if (!disposed && !guest.isDestroyed()) {
        publish()
      }
    }, PUBLISH_COALESCE_MS)
    publishTimer.unref?.()
  }
  const scheduleRetry = (): void => {
    if (disposed || retryTimer !== null || frames.unanswered.size === 0) {
      return
    }
    const minAttempts = pruneUnansweredAndFindMinAttempts(
      frames.unanswered,
      getSubframes(),
      CHALLENGE_RETRY_DELAYS_MS.length
    )
    if (minAttempts >= CHALLENGE_RETRY_DELAYS_MS.length || frames.unanswered.size === 0) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed || guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
        return
      }
      const subframesNow = getSubframes()
      for (const frame of Array.from(frames.unanswered)) {
        const state = belongsToGuest(guest, frame, subframesNow) ? subframesNow.get(frame) : null
        if (
          !state ||
          state.navigating ||
          state.dirty !== null ||
          state.retryAttempts >= CHALLENGE_RETRY_DELAYS_MS.length
        ) {
          frames.unanswered.delete(frame)
          continue
        }
        snapshotSubframe(frame, { deferPublish: true, retryAttempt: state.retryAttempts + 1 })
      }
      schedulePublish()
      scheduleRetry()
    }, CHALLENGE_RETRY_DELAYS_MS[minAttempts] ?? 3_000)
    retryTimer.unref?.()
  }
  const snapshotSubframe = (
    frame: Electron.WebFrameMain,
    options?: { deferPublish?: boolean; retryAttempt?: number }
  ): void => {
    if (guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
      return
    }
    frames.index(frame)
    const subframes = getSubframes()
    const existing = subframes.get(frame)
    const state = createSubframeState(existing, {
      generation: randomUUID(),
      retryAttempts: options?.retryAttempt ?? existing?.retryAttempts ?? 0
    })
    subframes.set(frame, state)
    frames.unanswered.add(frame)
    if (!options?.deferPublish) {
      schedulePublish()
    }
    try {
      frame.send(BROWSER_GUEST_PROTECTION_CHALLENGE, state.generation)
    } catch {
      state.generation = null
    }
    scheduleRetry()
  }
  const handleCommitted = (
    _event: Electron.Event,
    _url: string,
    _httpResponseCode: number,
    _httpStatusText: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      return
    }
    const frame = frames.resolve(frameProcessId, frameRoutingId)
    if (frame) {
      getSubframes().delete(frame)
      snapshotSubframe(frame, { retryAttempt: 0 })
    } else {
      schedulePublish()
    }
  }
  const handleFinishedLoad = (
    _event: Electron.Event,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      return
    }
    const frame = frames.resolve(frameProcessId, frameRoutingId)
    const state = frame ? getSubframes().get(frame) : undefined
    // Preserve retry budget across generic load-stop events; only unchallenged or navigating frames snapshot here.
    if (frame && (!state || state.navigating)) {
      snapshotSubframe(frame)
    }
  }
  const handleFrameCreated = (
    _event: Electron.Event,
    details?: { frame?: Electron.WebFrameMain | null }
  ): void => {
    if (details?.frame && details.frame !== guest.mainFrame) {
      snapshotSubframe(details.frame, { retryAttempt: 0 })
    } else {
      schedulePublish()
    }
  }
  const handleInPageNavigation = (
    _event: Electron.Event,
    _url: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      return
    }
    const frame = frames.resolve(frameProcessId, frameRoutingId)
    const state = frame ? getSubframes().get(frame) : undefined
    if (!state || state.pendingSameDocPostCount === null) {
      return
    }
    const beforeCount = state.pendingSameDocPostCount
    state.pendingSameDocPostCount = null
    const afterCount = readBrowserGuestCurrentFormDataCount(guest)
    // Latch POST on this frame only if its same-document update dropped a POST body (or pageState is unknown).
    if (beforeCount === 'unknown' || afterCount === 'unknown' || afterCount < beforeCount) {
      state.post = true
    }
    schedulePublish()
  }
  guest.on('frame-created', handleFrameCreated)
  guest.on('did-frame-navigate', handleCommitted)
  guest.on('did-frame-finish-load', handleFinishedLoad)
  guest.on('did-navigate-in-page', handleInPageNavigation)
  return {
    reset: (): void => {
      frames.clear()
      clearTimers()
    },
    invalidateChallenges: (): void => {
      frames.unanswered.clear()
      clearTimeout(retryTimer ?? undefined)
      retryTimer = null
      // Preserve per-document edited/POST latches across transient unresponsiveness until real commit/detachment.
      clearSubframeChallenges(frames.tracked, getSubframes())
    },
    snapshotSubframes: (mode: 'missing' | 'rechallenge' | 'reset'): void => {
      const children = readChildFrames(guest)
      frames.reconcile(children)
      if (!children) {
        return
      }
      const subframes = getSubframes()
      let challenged = false
      for (const child of children) {
        frames.index(child)
        const state = subframes.get(child)
        if (shouldChallengeSubframe(state, mode, CHALLENGE_RETRY_DELAYS_MS.length)) {
          snapshotSubframe(child, {
            deferPublish: true,
            retryAttempt: mode === 'reset' ? 0 : state?.retryAttempts
          })
          challenged = true
        }
      }
      if (challenged) {
        schedulePublish()
      }
    },
    handleChildNavigation: (
      isSameDocument: boolean,
      frame: Electron.WebFrameMain | null | undefined
    ): void => {
      if (!isSameDocument) {
        if (frame) {
          frames.index(frame)
          frames.unanswered.delete(frame)
          const subframes = getSubframes()
          subframes.set(frame, createSubframeState(subframes.get(frame), { navigating: true }))
        }
        schedulePublish()
        return
      }
      if (!frame) {
        if (readBrowserGuestCurrentFormDataCount(guest) !== 0) {
          markFallbackPost()
        }
        schedulePublish()
        return
      }
      frames.index(frame)
      const subframes = getSubframes()
      const existing = subframes.get(frame)
      if (existing?.post || existing?.pendingSameDocPostCount != null || existing?.edited) {
        return
      }
      const count = readBrowserGuestCurrentFormDataCount(guest)
      if (count !== 0) {
        subframes.set(
          frame,
          existing
            ? Object.assign(existing, { pendingSameDocPostCount: count })
            : createSubframeState(undefined, { pendingSameDocPostCount: count })
        )
        schedulePublish()
      }
    },
    handleUnloadHint: (senderFrame: Electron.WebFrameMain | null | undefined): void => {
      frames.forgetHint(senderFrame)
      if (!disposed && detachTimer === null) {
        detachTimer = setTimeout(() => {
          detachTimer = null
          if (!disposed && !guest.isDestroyed()) {
            frames.reconcile(readChildFrames(guest))
            publish()
          }
        }, DETACH_RECHECK_DELAY_MS)
        detachTimer.unref?.()
      }
    },
    handleReport: (senderFrame: Electron.WebFrameMain, payload: object): void => {
      const subframes = getSubframes()
      if (!belongsToGuest(guest, senderFrame, subframes)) {
        return
      }
      if ('ready' in payload && payload.ready === true) {
        snapshotSubframe(senderFrame, { retryAttempt: 0 })
        return
      }
      const state = subframes.get(senderFrame)
      if (!isGuestBlocked() && state && applySubframeReportPayload(state, payload)) {
        frames.unanswered.delete(senderFrame)
        schedulePublish()
      }
    },
    dispose: (): void => {
      disposed = true
      clearTimers()
      frames.clear()
      guest.off('frame-created', handleFrameCreated)
      guest.off('did-frame-navigate', handleCommitted)
      guest.off('did-frame-finish-load', handleFinishedLoad)
      guest.off('did-navigate-in-page', handleInPageNavigation)
    }
  }
}
