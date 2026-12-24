import type { WebContents } from 'electron'
import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '../../../../shared/concurrency/promise-settlement-waiters'
import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import { holdPaintUntilSettled, type CapturePaintHold } from '../debugger/guest-paint-hold'
import {
  isNativeCaptureBusy,
  occupyNativeCaptureLane,
  whenNativeCaptureLaneFree
} from '../../../window/visibility/native-capture-lane'

// Shared settle budget from capture submit across resizes and stop (4s + 1s gate = 5s total, under 10s confirm timeout).
const OFFSCREEN_CAPTURE_SETTLE_DEADLINE_MS = 4_000

type OffscreenCaptureEntry = {
  settled: Promise<void>
  isSettled: () => boolean
  deadlineAt: number
}

const activeOffscreenCaptures = new WeakMap<WebContents, OffscreenCaptureEntry>()
const foreignLaneSeenAt = new WeakMap<WebContents, number>()

function observeForeignLaneStart(webContents: WebContents): number {
  let seenAt = foreignLaneSeenAt.get(webContents)
  if (seenAt === undefined) {
    seenAt = Date.now()
    foreignLaneSeenAt.set(webContents, seenAt)
    whenNativeCaptureLaneFree(webContents, () => {
      foreignLaneSeenAt.delete(webContents)
    })
  }
  return seenAt
}

/** True while a screencast-owned offscreen capturePage is still within its bounded lane occupancy. */
export function hasActiveScreencastOffscreenCapture(webContents: WebContents): boolean {
  return activeOffscreenCaptures.has(webContents)
}

/** Tracks an offscreen capturePage on the page-wide lane with a bounded abandon deadline. */
export function registerOffscreenNativeCapture(
  webContents: WebContents,
  nativeCapture: Promise<unknown>,
  abandonMs: number
): { abandon: () => Promise<void> } {
  const now = Date.now()
  let settledFlag = false
  let abandonTimer: ReturnType<typeof setTimeout> | null = null
  let resolveBounded!: () => void
  const bounded = new Promise<void>((resolve) => {
    resolveBounded = resolve
  })
  const entry: OffscreenCaptureEntry = {
    settled: bounded,
    isSettled: () => settledFlag,
    deadlineAt: now + OFFSCREEN_CAPTURE_SETTLE_DEADLINE_MS
  }
  const finish = (): void => {
    if (settledFlag) {
      return
    }
    settledFlag = true
    if (abandonTimer !== null) {
      clearTimeout(abandonTimer)
      abandonTimer = null
    }
    if (activeOffscreenCaptures.get(webContents) === entry) {
      activeOffscreenCaptures.delete(webContents)
    }
    resolveBounded()
  }
  abandonTimer = setTimeout(finish, abandonMs)
  activeOffscreenCaptures.set(webContents, entry)
  occupyNativeCaptureLane(webContents, bounded)
  void nativeCapture.then(finish, finish)
  return {
    abandon: async () => {
      finish()
      // Allow occupyNativeCaptureLane's settlement reaction to clear the lane before fallback runs.
      await bounded
    }
  }
}

/** Waits for an active offscreen capture up to its settle deadline; returns false if `deadlineAt` expires first. */
export async function waitForOffscreenCaptureBeforeViewportChange(
  webContents: WebContents,
  deadlineAt?: number
): Promise<boolean> {
  if (webContents.isDestroyed() || webContents.isOffscreen?.() !== true) {
    return true
  }
  const entry = activeOffscreenCaptures.get(webContents)
  if (entry) {
    if (entry.isSettled()) {
      return true
    }
    const now = Date.now()
    const settleRemainingMs = entry.deadlineAt - now
    if (settleRemainingMs <= 0) {
      return true
    }
    const budgetTruncated = deadlineAt !== undefined && deadlineAt < entry.deadlineAt
    const waitMs = budgetTruncated ? deadlineAt - now : settleRemainingMs
    if (waitMs <= 0) {
      return false
    }
    return await new Promise<boolean>((resolve) => {
      let done = false
      const finish = (ready: boolean): void => {
        if (done) {
          return
        }
        done = true
        clearTimeout(timer)
        resolve(ready)
      }
      const timer = setTimeout(() => finish(!budgetTruncated), waitMs)
      void entry.settled.then(
        () => finish(true),
        () => finish(true)
      )
    })
  }
  if (!isNativeCaptureBusy(webContents)) {
    return true
  }
  const now = Date.now()
  const foreignDeadlineAt =
    observeForeignLaneStart(webContents) + OFFSCREEN_CAPTURE_SETTLE_DEADLINE_MS
  const settleRemainingMs = foreignDeadlineAt - now
  if (settleRemainingMs <= 0) {
    return true
  }
  const budgetTruncated = deadlineAt !== undefined && deadlineAt < foreignDeadlineAt
  const waitMs = budgetTruncated ? deadlineAt - now : settleRemainingMs
  if (waitMs <= 0) {
    return false
  }
  return await new Promise<boolean>((resolve) => {
    let done = false
    let cancelWait: () => void = () => {}
    const finish = (ready: boolean): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      cancelWait()
      resolve(ready)
    }
    const timer = setTimeout(() => finish(!budgetTruncated), waitMs)
    const cancel = whenNativeCaptureLaneFree(webContents, () => finish(true))
    if (done) {
      cancel()
    } else {
      cancelWait = cancel
    }
  })
}

/** Waits until no earlier offscreen native capture is unsettled, aborting immediately on `signal`. */
export function waitForOffscreenNativeCaptureLaneFree(
  webContents: WebContents,
  signal: AbortSignal,
  fallbackTimeoutMs: number
): Promise<boolean> {
  if (!isNativeCaptureBusy(webContents)) {
    return Promise.resolve(true)
  }
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  const hasBoundedScreencastEntry = activeOffscreenCaptures.has(webContents)
  const foreignRemainingMs = hasBoundedScreencastEntry
    ? null
    : observeForeignLaneStart(webContents) + fallbackTimeoutMs - Date.now()
  if (foreignRemainingMs !== null && foreignRemainingMs <= 0) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    let cancelLaneWait: () => void = () => {}
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (free: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      signal.removeEventListener('abort', onAbort)
      cancelLaneWait()
      resolve(free)
    }
    const onAbort = (): void => finish(false)
    // Screencast entries already release the lane at their abandon timer; avoid a second racing timer.
    if (foreignRemainingMs !== null) {
      timer = setTimeout(() => finish(false), foreignRemainingMs)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    const cancel = whenNativeCaptureLaneFree(webContents, () => finish(true))
    if (settled) {
      cancel()
    } else {
      cancelLaneWait = cancel
    }
  })
}

/** Captures a viewport image via `webContents.capturePage`, enforcing single-flight offscreen lane occupancy. */
export async function captureScreencastNativePageImage(args: {
  size: { width: number; height: number }
  hostDeviceScaleFactor: number
  onViewportMismatch: () => void
  webContents: WebContents
  holdPaint: CapturePaintHold
  captureSignal: AbortSignal
  timeoutMs: number
  isStale: () => boolean
}): Promise<Electron.NativeImage | null> {
  const { webContents, holdPaint, captureSignal, timeoutMs } = args
  const offscreen = webContents.isOffscreen?.() === true
  const deadlineAt = Date.now() + timeoutMs
  while (true) {
    const remainingMs = deadlineAt - Date.now()
    if (remainingMs <= 0 || args.isStale()) {
      return null
    }
    if (offscreen) {
      const laneFree = await waitForOffscreenNativeCaptureLaneFree(
        webContents,
        captureSignal,
        remainingMs
      )
      if (!laneFree || args.isStale()) {
        return null
      }
    }
    const submitRemainingMs = deadlineAt - Date.now()
    if (submitRemainingMs <= 0 || args.isStale()) {
      return null
    }
    const captureState: {
      abandon: (() => Promise<void>) | null
      gaveUp: boolean
      lostLaneRace: boolean
    } = { abandon: null, gaveUp: false, lostLaneRace: false }
    // Prefer capturePage to avoid CDP tiling; stopped compositing can leave it pending.
    const pendingCapture = captureOffscreenPage(webContents, () => {
      if (captureState.gaveUp || args.isStale()) {
        return Promise.resolve(null)
      }
      if (offscreen && isNativeCaptureBusy(webContents)) {
        captureState.lostLaneRace = true
        return Promise.resolve(null)
      }
      const laneRemainingMs = deadlineAt - Date.now()
      if (offscreen && laneRemainingMs <= 0) {
        return Promise.resolve(null)
      }
      // Crop in host DIPs; the embedder can be larger than the emulated page.
      const nativeCapture = holdPaintUntilSettled(holdPaint, () =>
        webContents.capturePage({ x: 0, y: 0, ...args.size })
      )
      if (offscreen) {
        captureState.abandon = registerOffscreenNativeCapture(
          webContents,
          nativeCapture,
          laneRemainingMs
        ).abandon
      }
      return nativeCapture
    })
    const timeoutError = new Error('Snapshot capture timed out')
    try {
      const image = await sharedPromiseSettlementWaiters(pendingCapture).wait({
        signal: captureSignal,
        timeoutMs: submitRemainingMs,
        deferSettled: true,
        createAbortError: () => abortSignalReason(captureSignal),
        createTimeoutError: () => timeoutError
      })
      if (captureState.lostLaneRace) {
        continue
      }
      const capturedSize = image?.getSize()
      if (
        capturedSize?.width &&
        capturedSize.height &&
        (Math.abs(capturedSize.width - args.size.width * args.hostDeviceScaleFactor) > 1 ||
          Math.abs(capturedSize.height - args.size.height * args.hostDeviceScaleFactor) > 1) &&
        !args.isStale()
      ) {
        args.onViewportMismatch()
        return null
      }
      return image
    } catch (error) {
      captureState.gaveUp = true
      if (error === timeoutError) {
        if (captureState.abandon) {
          await captureState.abandon()
        }
        return null
      }
      throw error
    }
  }
}
