import { randomUUID } from 'node:crypto'
import { BROWSER_GUEST_PROTECTION_CHALLENGE } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import type { GuestFormDataTracker } from './browser-guest-post-latch'
import {
  createSubframeScheduler,
  SUBFRAME_CHALLENGE_RETRY_DELAYS_MS
} from './browser-guest-subframe-retry'
import {
  applySubframeReportPayload,
  belongsToGuest,
  clearSubframeChallenges,
  createSubframeFrameIndex,
  createSubframeState,
  readChildFrames,
  readSubframesDiscardProtection,
  shouldChallengeSubframe,
  type SubframeProtection
} from './browser-guest-subframe-tree'

export { readChildFrames, readSubframesDiscardProtection, type SubframeProtection }

export function createSubframeProtectionController(args: {
  guest: Electron.WebContents
  isGuestBlocked: () => boolean
  getSubframes: () => WeakMap<Electron.WebFrameMain, SubframeProtection>
  formData: GuestFormDataTracker
  markFallbackPost: () => void
  onChallenge: (previous: string | null | undefined, generation: string) => void
  onSubframeReport: (state: SubframeProtection) => boolean
  resumeAfterNavigation: () => boolean
  onMainFrameLoadFailed: () => void
  publish: () => void
}) {
  const { guest, isGuestBlocked, getSubframes, formData, publish } = args
  const frames = createSubframeFrameIndex(guest, getSubframes)

  const snapshotSubframe = (
    frame: Electron.WebFrameMain,
    options?: { deferPublish?: boolean; retryAttempt?: number; resend?: boolean }
  ): boolean => {
    if (guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
      return false
    }
    frames.index(frame)
    const subframes = getSubframes()
    const existing = subframes.get(frame)
    // A background resend must not invalidate an admission reply already in flight.
    const retryGeneration = options?.resend ? existing?.generation : null
    const generation = retryGeneration ?? randomUUID()
    if (!retryGeneration) {
      args.onChallenge(existing?.generation, generation)
    }
    const state = createSubframeState(existing, {
      generation,
      challenged: true,
      retryAttempts: options?.retryAttempt ?? existing?.retryAttempts ?? 0
    })
    subframes.set(frame, state)
    frames.unanswered.add(frame)
    if (!options?.deferPublish) {
      scheduler.schedulePublish()
    }
    let sent = true
    try {
      frame.send(BROWSER_GUEST_PROTECTION_CHALLENGE, state.generation)
    } catch {
      state.generation = retryGeneration ?? null
      sent = false
    }
    scheduler.scheduleRetry()
    return sent
  }

  const scheduler = createSubframeScheduler({
    guest,
    isGuestBlocked,
    getSubframes,
    unanswered: frames.unanswered,
    reconcile: frames.reconcile,
    retryFrame: (frame, retryAttempt) =>
      snapshotSubframe(frame, { deferPublish: true, retryAttempt, resend: true }),
    publish
  })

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
    formData.reset()
    const frame = frames.resolve(frameProcessId, frameRoutingId)
    if (frame) {
      getSubframes().delete(frame)
      snapshotSubframe(frame, { retryAttempt: 0 })
    } else {
      scheduler.schedulePublish()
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
    if (state?.navigating && args.resumeAfterNavigation()) {
      return
    }
    if (frame && (!state?.challenged || state.navigating)) {
      snapshotSubframe(frame)
    }
  }
  const handleFailedLoad = (
    _event: Electron.Event,
    _errorCode: number,
    _errorDescription: string,
    _validatedUrl: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      args.onMainFrameLoadFailed()
      return
    }
    const frame = frames.resolve(frameProcessId, frameRoutingId)
    const state = frame ? getSubframes().get(frame) : undefined
    if (frame && state?.navigating && !args.resumeAfterNavigation()) {
      snapshotSubframe(frame)
    }
  }
  const handleFrameCreated = (
    _event: Electron.Event,
    details?: { frame?: Electron.WebFrameMain | null }
  ): void => {
    formData.reset()
    if (details?.frame && details.frame !== guest.mainFrame) {
      snapshotSubframe(details.frame, { retryAttempt: 0 })
    } else {
      scheduler.schedulePublish()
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
    // Latch POST on this frame only if its same-document update dropped a POST body (or pageState is unknown).
    if (formData.didDropPostBody(beforeCount)) {
      state.post = true
    }
    scheduler.schedulePublish()
  }

  guest.on('frame-created', handleFrameCreated)
  guest.on('did-frame-navigate', handleCommitted)
  guest.on('did-frame-finish-load', handleFinishedLoad)
  guest.on('did-fail-provisional-load', handleFailedLoad)
  guest.on('did-fail-load', handleFailedLoad)
  guest.on('did-navigate-in-page', handleInPageNavigation)

  return {
    reset: (): void => {
      frames.clear()
      scheduler.clearTimers()
    },
    invalidateChallenges: (): void => {
      frames.unanswered.clear()
      scheduler.clearRetry()
      // Preserve per-document edited/POST latches across transient unresponsiveness until real commit/detachment.
      clearSubframeChallenges(frames.tracked, getSubframes())
    },
    challengeAllForRefresh: (children: readonly Electron.WebFrameMain[]): boolean => {
      frames.reconcile(children)
      let allSent = true
      for (const child of children) {
        if (!snapshotSubframe(child, { deferPublish: true })) {
          allSent = false
        }
      }
      return allSent
    },
    snapshotSubframes: (
      mode: 'missing' | 'rechallenge' | 'reset',
      allowClearNavigating: boolean
    ): void => {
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
        if (
          shouldChallengeSubframe(
            state,
            mode,
            SUBFRAME_CHALLENGE_RETRY_DELAYS_MS.length,
            allowClearNavigating
          )
        ) {
          snapshotSubframe(child, {
            deferPublish: true,
            retryAttempt: mode === 'reset' ? 0 : state?.retryAttempts
          })
          challenged = true
        }
      }
      if (challenged) {
        scheduler.schedulePublish()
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
        scheduler.schedulePublish()
        return
      }
      if (!frame) {
        if (formData.readCount() !== 0) {
          args.markFallbackPost()
        }
        scheduler.schedulePublish()
        return
      }
      frames.index(frame)
      const subframes = getSubframes()
      const existing = subframes.get(frame)
      if (existing?.post || existing?.pendingSameDocPostCount != null || existing?.edited) {
        return
      }
      const count = formData.readCount()
      if (count !== 0) {
        subframes.set(
          frame,
          existing
            ? Object.assign(existing, { pendingSameDocPostCount: count })
            : createSubframeState(undefined, { pendingSameDocPostCount: count })
        )
        scheduler.schedulePublish()
      }
    },
    handleUnloadHint: (senderFrame: Electron.WebFrameMain | null | undefined): void => {
      frames.forgetHint(senderFrame)
      scheduler.scheduleDetachRecheck()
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
        if (!args.onSubframeReport(state)) {
          scheduler.schedulePublish()
        }
      }
    },
    dispose: (): void => {
      scheduler.dispose()
      frames.clear()
      guest.off('frame-created', handleFrameCreated)
      guest.off('did-frame-navigate', handleCommitted)
      guest.off('did-frame-finish-load', handleFinishedLoad)
      guest.off('did-fail-provisional-load', handleFailedLoad)
      guest.off('did-fail-load', handleFailedLoad)
      guest.off('did-navigate-in-page', handleInPageNavigation)
    }
  }
}
