import { BrowserWindow } from 'electron'
import { isWindowlessLaunch } from '../../../window/activation/foreground-activation-policy'
import {
  isMainWindowVisible,
  onMainWindowBecameVisible
} from '../../../window/visibility/main-window-visibility'

// Why 10 s: a cooldown lasts 5 to 60 min, and each resync only re-reads what the renderer shows.
const CRASH_FUSE_RESYNC_INTERVAL_MS = 10_000
// Why a cap: each resync makes the renderer re-read a root, so many dropped roots take turns instead of all at once.
const MAX_RESYNCS_PER_TICK = 8

// One shared timer, so many roots dropped together cost one wakeup per interval.
const resyncs = new Map<string, () => void>()
// Why a root key, not insertion order: each failed retry re-registers, which would restart the turn order.
let lastResyncedKey: string | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let stopWaitingForShow: (() => void) | null = null

function shouldResyncNow(): boolean {
  const windows = BrowserWindow.getAllWindows()
  // A windowless launch never shows, so it has no show signal to wait for.
  return windows.length === 0 || windows.some(isMainWindowVisible) || isWindowlessLaunch()
}

function runNextBatch(): void {
  const keys = [...resyncs.keys()].sort()
  const start = lastResyncedKey === null ? 0 : keys.findIndex((key) => key > lastResyncedKey!)
  const count = Math.min(MAX_RESYNCS_PER_TICK, keys.length)
  for (let i = 0; i < count; i++) {
    const key = keys[(Math.max(start, 0) + i) % keys.length]
    lastResyncedKey = key
    resyncs.get(key)?.()
  }
}

function schedule(): void {
  timer = setTimeout(() => {
    timer = null
    if (!shouldResyncNow()) {
      // Hidden windows read nothing; resync on show instead of every interval.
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

/** Calls `resync` for `rootKey` on a slow cadence while a window shows, until the returned stop. */
export function startCrashFuseResync(rootKey: string, resync: () => void): () => void {
  resyncs.set(rootKey, resync)
  if (!timer && !stopWaitingForShow) {
    schedule()
  }
  return () => {
    if (resyncs.get(rootKey) === resync) {
      resyncs.delete(rootKey)
    }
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
