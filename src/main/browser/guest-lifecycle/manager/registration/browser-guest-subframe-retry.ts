import {
  belongsToGuest,
  pruneUnansweredAndFindMinAttempts,
  readChildFrames,
  type SubframeProtection
} from './browser-guest-subframe-tree'

export const SUBFRAME_CHALLENGE_RETRY_DELAYS_MS = [250, 1_000, 3_000] as const
const PUBLISH_COALESCE_MS = 16
const DETACH_RECHECK_DELAY_MS = 50

export function createSubframeScheduler(args: {
  guest: Electron.WebContents
  isGuestBlocked: () => boolean
  getSubframes: () => WeakMap<Electron.WebFrameMain, SubframeProtection>
  unanswered: Set<Electron.WebFrameMain>
  reconcile: (children: readonly Electron.WebFrameMain[] | null) => void
  retryFrame: (frame: Electron.WebFrameMain, retryAttempt: number) => void
  publish: () => void
}) {
  const { guest, isGuestBlocked, getSubframes, unanswered, reconcile, retryFrame, publish } = args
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
  const clearRetry = (): void => {
    clearTimeout(retryTimer ?? undefined)
    retryTimer = null
  }
  const schedulePublish = (): void => {
    if (publishTimer !== null || disposed) {
      return
    }
    publishTimer = setTimeout(() => {
      publishTimer = null
      if (!disposed && !guest.isDestroyed()) {
        // Drop strong references to removed iframes even when no pagehide or load-stop fires.
        reconcile(readChildFrames(guest))
        publish()
      }
    }, PUBLISH_COALESCE_MS)
    publishTimer.unref?.()
  }
  const scheduleRetry = (): void => {
    if (disposed || retryTimer !== null || unanswered.size === 0) {
      return
    }
    const minAttempts = pruneUnansweredAndFindMinAttempts(
      unanswered,
      getSubframes(),
      SUBFRAME_CHALLENGE_RETRY_DELAYS_MS.length
    )
    if (minAttempts >= SUBFRAME_CHALLENGE_RETRY_DELAYS_MS.length || unanswered.size === 0) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed || guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
        return
      }
      reconcile(readChildFrames(guest))
      const subframesNow = getSubframes()
      for (const frame of Array.from(unanswered)) {
        const state = belongsToGuest(guest, frame, subframesNow) ? subframesNow.get(frame) : null
        if (
          !state ||
          state.navigating ||
          state.dirty !== null ||
          state.retryAttempts >= SUBFRAME_CHALLENGE_RETRY_DELAYS_MS.length
        ) {
          unanswered.delete(frame)
          continue
        }
        retryFrame(frame, state.retryAttempts + 1)
      }
      schedulePublish()
      scheduleRetry()
    }, SUBFRAME_CHALLENGE_RETRY_DELAYS_MS[minAttempts] ?? 3_000)
    retryTimer.unref?.()
  }
  const scheduleDetachRecheck = (): void => {
    if (disposed || detachTimer !== null) {
      return
    }
    detachTimer = setTimeout(() => {
      detachTimer = null
      if (!disposed && !guest.isDestroyed()) {
        reconcile(readChildFrames(guest))
        publish()
      }
    }, DETACH_RECHECK_DELAY_MS)
    detachTimer.unref?.()
  }
  return {
    clearTimers,
    clearRetry,
    schedulePublish,
    scheduleRetry,
    scheduleDetachRecheck,
    dispose: () => {
      disposed = true
      clearTimers()
    }
  }
}
