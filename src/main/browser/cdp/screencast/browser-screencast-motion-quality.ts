import type { BrowserScreencastFrameMetadata } from '#shared/browser/screencast/browser-screencast-protocol'
import { screencastEncoderSettingsEqual } from './browser-screencast-frame-budget'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastOptions
} from './browser-screencast-stream-types'

// Live frames this close together mean the page is scrolling or animating.
const MOTION_FRAME_GAP_MS = 100
// The page counts as still once no live frame came for this long.
const MOTION_QUIET_MS = 150
// Wait out the gap between the last scroll and the overlay scrollbar fading.
const SHARP_FRAME_QUIET_MS = 500
const SCROLLBAR_FRAME_INTERVAL_MS = 100
// Give a congested link longer to drain before a large still competes with another drag.
const CONGESTED_QUIET_MS = 850
// Avoid switching back mid-swipe as soon as the smaller frames clear the queue.
const RECOVERY_MS = 1_500
const MOTION_QUALITY = 62
const MOTION_SCALE = 0.58
// Page.startScreencast's smallest useful cap, as the budget normalizer clamps it.
const MOTION_MIN_WIDTH = 320
const MOTION_MIN_HEIGHT = 240

export type BrowserScreencastMotionQuality = {
  /** Returns the pacing interval for this live frame. */
  noteLiveFrame: (
    metadata: BrowserScreencastFrameMetadata,
    previous: BrowserScreencastFrameMetadata | null
  ) => number
  /** Returns a rollback when changing the live encoder, or null for still/pacing changes. */
  setFullBudget: (budget: BrowserScreencastFrameBudget) => (() => void) | null
  isLowered: () => boolean
  onStillFailed: () => void
  dispose: () => void
}

/** Reduce the live bitrate during congestion and recover even on pages that never go still. */
export function createBrowserScreencastMotionQuality(deps: {
  /** What Chromium encodes now; this module lowers and restores its size and quality. */
  options: BrowserScreencastOptions
  isBacklogged: () => boolean
  restartScreencast: (rollback: () => void) => void
  sendSharpFrame: (
    metadata: BrowserScreencastFrameMetadata,
    budget: BrowserScreencastFrameBudget
  ) => void
}): BrowserScreencastMotionQuality {
  const { options } = deps
  let full: BrowserScreencastFrameBudget = pickBudget(options)
  let lowered: Pick<BrowserScreencastFrameBudget, 'maxWidth' | 'maxHeight'> | null = null
  let adaptationFailed = false
  let lastLiveFrameAt = 0
  let lastMotionAt = 0
  let settlingUntil = 0
  let recoveredMs = 0
  let quietTimer: ReturnType<typeof setTimeout> | null = null

  const applyQuality = (): void => {
    Object.assign(options, full)
    if (!lowered) {
      return
    }
    Object.assign(options, {
      quality: Math.min(full.quality, MOTION_QUALITY),
      maxWidth: Math.min(full.maxWidth, lowered.maxWidth),
      maxHeight: Math.min(full.maxHeight, lowered.maxHeight)
    })
  }

  const changeQuality = (next: typeof lowered): void => {
    if (adaptationFailed) {
      return
    }
    const previous = lowered
    lowered = next
    recoveredMs = 0
    applyQuality()
    deps.restartScreencast(() => {
      adaptationFailed = true
      lowered = previous
      applyQuality()
    })
  }

  const clearQuietTimer = (): void => {
    if (quietTimer) {
      clearTimeout(quietTimer)
      quietTimer = null
    }
  }

  const lower = ({ imageWidth, imageHeight }: BrowserScreencastFrameMetadata): void => {
    if (lowered || !imageWidth || !imageHeight) {
      return
    }
    changeQuality({
      maxWidth: Math.max(MOTION_MIN_WIDTH, Math.ceil(imageWidth * MOTION_SCALE)),
      maxHeight: Math.max(MOTION_MIN_HEIGHT, Math.ceil(imageHeight * MOTION_SCALE))
    })
  }

  const armQuietTimer = (metadata: BrowserScreencastFrameMetadata): void => {
    clearQuietTimer()
    // The scrollbar fade can use up the scroll delay. Still require a quiet compositor.
    const sinceMotion = lastMotionAt ? lastLiveFrameAt - lastMotionAt : 0
    const stillDelay =
      (lowered && !settlingUntil ? CONGESTED_QUIET_MS : SHARP_FRAME_QUIET_MS) - sinceMotion
    const quietMs = Math.max(
      MOTION_QUIET_MS,
      full.maxStillFrameBytes ? stillDelay : 0,
      options.minFrameIntervalMs + 100
    )
    const finish = (): void => {
      quietTimer = null
      lastMotionAt = 0
      settlingUntil = 0
      // Restarting a live encoder also sends a frame, which would overwrite the sharper still.
      if (lowered && !full.maxStillFrameBytes) {
        changeQuality(null)
      }
      recoveredMs = 0
      deps.sendSharpFrame(metadata, full)
    }
    quietTimer = setTimeout(() => {
      // Slow acknowledgements may arrive well after the last compositor update.
      const remaining = CONGESTED_QUIET_MS - sinceMotion - quietMs
      if (full.maxStillFrameBytes && remaining > 0 && deps.isBacklogged()) {
        // Keep the same deadline when the restarted encoder sends its first frame.
        lastMotionAt ||= lastLiveFrameAt
        lower(metadata)
        quietTimer = setTimeout(finish, remaining)
      } else {
        finish()
      }
    }, quietMs)
  }

  return {
    noteLiveFrame: (metadata, previous) => {
      const now = Date.now()
      const motionGapMs = Math.max(MOTION_FRAME_GAP_MS, options.minFrameIntervalMs + 50)
      const gap = now - lastLiveFrameAt
      lastLiveFrameAt = now
      if (
        !previous ||
        previous.scrollOffsetX !== metadata.scrollOffsetX ||
        previous.scrollOffsetY !== metadata.scrollOffsetY
      ) {
        lastMotionAt = previous ? now : 0
        settlingUntil = 0
        // Retry a rejected restoration after new scrolling, never on the restart's own repaint.
        if (lowered && previous) {
          adaptationFailed = false
        }
      } else if (
        full.maxStillFrameBytes &&
        gap > MOTION_QUIET_MS &&
        now - lastMotionAt < SHARP_FRAME_QUIET_MS
      ) {
        settlingUntil = lastMotionAt + CONGESTED_QUIET_MS
      }
      if (lowered) {
        // Sparse animations must also recover, but idle time doesn't measure throughput.
        const frameMs = options.minFrameIntervalMs || motionGapMs
        recoveredMs = deps.isBacklogged() ? 0 : recoveredMs + Math.min(gap, frameMs)
        const recoveryMs = lastMotionAt && full.maxStillFrameBytes ? 2 * RECOVERY_MS : RECOVERY_MS
        if (recoveredMs >= recoveryMs) {
          changeQuality(null)
        }
      } else if (gap < motionGapMs && deps.isBacklogged()) {
        lower(metadata)
      }
      if (lowered || full.maxStillFrameBytes) {
        armQuietTimer(metadata)
      } else {
        clearQuietTimer()
      }
      // Coalesce the overlay scrollbar fade. A new scroll position immediately restores the live rate.
      return now < settlingUntil
        ? Math.max(SCROLLBAR_FRAME_INTERVAL_MS, options.minFrameIntervalMs)
        : options.minFrameIntervalMs
    },
    setFullBudget: (budget) => {
      const restart = !screencastEncoderSettingsEqual(full, budget)
      const previous = full
      const previousFailure = adaptationFailed
      clearQuietTimer()
      recoveredMs = 0
      full = pickBudget(budget)
      applyQuality()
      if (!restart) {
        return null
      }
      adaptationFailed = false
      return () => {
        adaptationFailed = previousFailure
        full = previous
        applyQuality()
      }
    },
    isLowered: () => lowered !== null,
    onStillFailed: () => {
      if (lowered) {
        changeQuality(null)
      }
    },
    dispose: clearQuietTimer
  }
}

function pickBudget(budget: BrowserScreencastFrameBudget): BrowserScreencastFrameBudget {
  return {
    quality: budget.quality,
    maxWidth: budget.maxWidth,
    maxHeight: budget.maxHeight,
    maxStillFrameBytes: budget.maxStillFrameBytes,
    everyNthFrame: budget.everyNthFrame,
    minFrameIntervalMs: budget.minFrameIntervalMs
  }
}
