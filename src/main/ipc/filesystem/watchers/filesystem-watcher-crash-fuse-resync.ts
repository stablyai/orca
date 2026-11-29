import { BrowserWindow } from 'electron'
import {
  isMainWindowVisible,
  onMainWindowBecameVisible
} from '../../../window/visibility/main-window-visibility'

// Why 10 s: a cooldown lasts 5 to 60 min, and each resync only re-reads what the renderer shows.
const CRASH_FUSE_RESYNC_INTERVAL_MS = 10_000

// One shared timer, so many roots dropped together cost one wakeup per interval.
const resyncs = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | null = null
let stopWaitingForShow: (() => void) | null = null

let windowHasBeenVisible = false

// Why only once shown: a background or never-shown window has no show signal to wait for.
function shouldResyncNow(): boolean {
  if (BrowserWindow.getAllWindows().some(isMainWindowVisible)) {
    windowHasBeenVisible = true
    return true
  }
  return !windowHasBeenVisible
}

// Why a cap: each resync makes the renderer re-read a root, so many dropped roots take turns instead of all at once.
const MAX_RESYNCS_PER_TICK = 8

function runNextBatch(): void {
  const batch: (() => void)[] = []
  for (const resync of resyncs) {
    if (batch.length >= MAX_RESYNCS_PER_TICK) {
      break
    }
    batch.push(resync)
  }
  for (const resync of batch) {
    // Re-adding moves it to the back, so the next tick starts with the roots this one skipped.
    resyncs.delete(resync)
    resyncs.add(resync)
    resync()
  }
}

function schedule(): void {
  timer = setTimeout(() => {
    timer = null
    if (!shouldResyncNow()) {
      // Hidden windows read nothing; resync once on show instead of every interval.
      stopWaitingForShow = onMainWindowBecameVisible(() => {
        stopWaitingForShow?.()
        stopWaitingForShow = null
        runNextBatch()
        schedule()
      })
      return
    }
    runNextBatch()
    schedule()
  }, CRASH_FUSE_RESYNC_INTERVAL_MS)
  timer.unref?.()
}

/** Calls `resync` on a slow cadence while the window shows, until the returned stop. */
export function startCrashFuseResync(resync: () => void): () => void {
  resyncs.add(resync)
  if (!timer && !stopWaitingForShow) {
    schedule()
  }
  return () => {
    resyncs.delete(resync)
    if (resyncs.size > 0) {
      return
    }
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    stopWaitingForShow?.()
    stopWaitingForShow = null
  }
}
