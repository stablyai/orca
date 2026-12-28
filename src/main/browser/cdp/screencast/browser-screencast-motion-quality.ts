import type { BrowserScreencastFrameMetadata } from '#shared/browser/screencast/browser-screencast-protocol'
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
  noteLiveFrame: (metadata: BrowserScreencastFrameMetadata) => void
  /** The viewers' budget changed; while in motion only its pace applies at once. */
  setFullBudget: (budget: BrowserScreencastFrameBudget) => void
  dispose: () => void
}

/** Reduce the live bitrate during congestion and recover even on pages that never go still. */
export function createBrowserScreencastMotionQuality(deps: {
  /** What Chromium encodes now; this module lowers and restores its size and quality. */
  options: BrowserScreencastOptions
  isBacklogged: () => boolean
  restartScreencast: () => void
  sendSharpFrame: (
    metadata: BrowserScreencastFrameMetadata,
    budget: BrowserScreencastFrameBudget
  ) => void
}): BrowserScreencastMotionQuality {
  const { options } = deps
  let full: BrowserScreencastFrameBudget = pickBudget(options)
  let lowered: Pick<BrowserScreencastFrameBudget, 'maxWidth' | 'maxHeight'> | null = null
  let lastLiveFrameAt = 0
  let recoveredMs = 0
  let quietTimer: ReturnType<typeof setTimeout> | null = null

  const applyLowered = (): void => {
    if (!lowered) {
      return
    }
    Object.assign(options, {
      quality: Math.min(full.quality, MOTION_QUALITY),
      maxWidth: Math.min(full.maxWidth, lowered.maxWidth),
      maxHeight: Math.min(full.maxHeight, lowered.maxHeight)
    })
  }

  const restore = (): void => {
    lowered = null
    recoveredMs = 0
    Object.assign(options, full)
    deps.restartScreencast()
  }

  const armQuietTimer = (metadata: BrowserScreencastFrameMetadata): void => {
    if (quietTimer) {
      clearTimeout(quietTimer)
    }
    const stillDelay = lowered ? CONGESTED_QUIET_MS : SHARP_FRAME_QUIET_MS
    const quietMs = Math.max(
      full.maxStillFrameBytes ? stillDelay : MOTION_QUIET_MS,
      options.minFrameIntervalMs + 100
    )
    quietTimer = setTimeout(() => {
      quietTimer = null
      // Restarting a live encoder also sends a frame, which would overwrite the sharper still.
      if (lowered && !full.maxStillFrameBytes) {
        restore()
      }
      recoveredMs = 0
      deps.sendSharpFrame(metadata, full)
    }, quietMs)
  }

  return {
    noteLiveFrame: (metadata) => {
      const now = Date.now()
      const motionGapMs = Math.max(MOTION_FRAME_GAP_MS, options.minFrameIntervalMs + 50)
      const gap = now - lastLiveFrameAt
      lastLiveFrameAt = now
      const { imageWidth, imageHeight } = metadata
      if (lowered) {
        // Sparse animations must also recover, but idle time doesn't measure throughput.
        recoveredMs = deps.isBacklogged() ? 0 : recoveredMs + Math.min(gap, motionGapMs)
        if (recoveredMs >= RECOVERY_MS) {
          restore()
        }
      } else if (gap < motionGapMs && imageWidth && imageHeight && deps.isBacklogged()) {
        lowered = {
          maxWidth: Math.max(MOTION_MIN_WIDTH, Math.ceil(imageWidth * MOTION_SCALE)),
          maxHeight: Math.max(MOTION_MIN_HEIGHT, Math.ceil(imageHeight * MOTION_SCALE))
        }
        applyLowered()
        deps.restartScreencast()
      }
      if (lowered || full.maxStillFrameBytes) {
        armQuietTimer(metadata)
      } else if (quietTimer) {
        clearTimeout(quietTimer)
        quietTimer = null
      }
    },
    setFullBudget: (budget) => {
      full = pickBudget(budget)
      Object.assign(options, full)
      applyLowered()
    },
    dispose: () => {
      if (quietTimer) {
        clearTimeout(quietTimer)
        quietTimer = null
      }
    }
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
