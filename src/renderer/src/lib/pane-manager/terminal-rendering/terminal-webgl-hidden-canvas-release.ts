import {
  getEarliestHiddenDeadline,
  getWindowHiddenDeadline,
  invokeBestEffort,
  isTerminalSynchronizedOutputActive,
  isWindowHiddenDeadlineExpired,
  trackWindowHiddenDeadline,
  untrackWindowHiddenDeadline
} from './terminal-webgl-window-hidden-deadline'
import { cancelStaggeredRestore, enqueueStaggeredRestore } from './terminal-webgl-staggered-restore'
import {
  observeWebglCanvasGeometry,
  subscribeTerminalSyncSettle,
  toggleWeakFlag,
  type CanvasReleaseRecord
} from './terminal-webgl-canvas-observers'
import { cancelPendingRestoredCanvasSyncClose } from './terminal-render-pause-release'
export {
  createHiddenWebglReleaseHooks,
  releaseHiddenWebglResources,
  restoreWebglRendererAfterRelease,
  shrinkHiddenWebglAtlasTextures,
  suppressWebglRendererWhileReleased
} from './terminal-webgl-atlas-shrink'

export const HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS = 30_000
export const CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS = 5_000
const SYNC_FRAME_COLLAPSE_RETRY_MS = 250
const SYNC_FRAME_WATCHDOG_CHECK_MS = 1_100

const releasesByCanvas = new WeakMap<HTMLCanvasElement, CanvasReleaseRecord>()
const canvasByTerminal = new WeakMap<object, HTMLCanvasElement>()
const occludedTerminals = new WeakSet<object>()
const suspendedTerminals = new WeakSet<object>()

type CanvasReleaseHooks =
  | (() => void)
  | {
      onRelease?: () => void
      onBeforeRestore?: () => void
      isSynchronizedFrameActive?: () => boolean
      /** False for laid-out hidden prewarms (e.g. opacity:0 worktrees) so unminimize defers them after visible paint. */
      isVisible?: () => boolean
    }

/**
 * Chromium keeps a display:none WebGL canvas's drawing buffers (on macOS a back buffer plus up to
 * four pooled full-size surfaces), so collapse the backing store once the canvas has stayed hidden
 * past the grace deadline. `restore` reallocates and draws synchronously on reveal before first
 * paint; `canRelease` vetoes panes whose reveal must stay allocation-free.
 */
export function releaseWebglCanvasBackingWhileHidden(
  canvas: HTMLCanvasElement,
  canRelease: () => boolean,
  restore: (devicePixelSize: { width: number; height: number } | null) => void,
  hooks?: CanvasReleaseHooks,
  terminalKey?: object,
  subscribeReleasable?: (onReleasable: () => void) => (() => void) | null
): void {
  const hookObj = typeof hooks === 'function' ? undefined : hooks
  const onRelease = typeof hooks === 'function' ? hooks : hookObj?.onRelease
  const onBeforeRestore = hookObj?.onBeforeRestore
  const isSynchronizedFrameActive = hookObj?.isSynchronizedFrameActive
  const isSurfaceVisible = hookObj?.isVisible ?? (() => true)
  const view = canvas.ownerDocument.defaultView
  if (!view?.ResizeObserver || !view.MutationObserver || releasesByCanvas.has(canvas)) {
    return
  }
  if (terminalKey) {
    canvasByTerminal.set(terminalKey, canvas)
  }
  const now = Date.now()
  const initiallyOccluded = Boolean(terminalKey && occludedTerminals.has(terminalKey))
  const initiallySuspended = Boolean(terminalKey && suspendedTerminals.has(terminalKey))
  const clearReleasableSubscription = (): void => {
    release.unsubscribeReleasable?.()
    release.unsubscribeReleasable = null
  }
  const clearSyncSettleSubscription = (): void => {
    release.unsubscribeSyncSettle?.()
    release.unsubscribeSyncSettle = null
    release.syncWatchdogChecked = false
  }
  const isSyncActive = (): boolean =>
    isSynchronizedFrameActive?.() ?? isTerminalSynchronizedOutputActive(release.terminalKey)
  const cancelTimer = (): void => {
    clearReleasableSubscription()
    if (release.timer !== null) {
      view.clearTimeout(release.timer)
    }
    release.timer = release.timerDeadline = null
  }
  const restoreNow = (): void => {
    clearSyncSettleSubscription()
    cancelStaggeredRestore(release)
    release.released = false
    invokeBestEffort(onBeforeRestore)
    restore(release.lastDevicePixelSize)
  }
  const armReleasableWatch = (nowMs: number): void => {
    const windowDeadline = getWindowHiddenDeadline()
    // Keep any pending whole-window hide timer armed even when a worktree prewarm vetoes an earlier deadline.
    if (windowDeadline !== null) {
      armTimer(windowDeadline)
    } else if (!subscribeReleasable) {
      armTimer(nowMs + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS)
    }
    if (subscribeReleasable) {
      clearReleasableSubscription()
      release.unsubscribeReleasable = subscribeReleasable(() => {
        clearReleasableSubscription()
        syncHiddenState()
      })
    }
  }
  const collapseBacking = (): void => {
    const nowMs = Date.now()
    // Worktree hover/neighbor prewarm cannot override an expired whole-window hide/minimize deadline.
    if (!isWindowHiddenDeadlineExpired(nowMs) && !canRelease()) {
      if (release.released && getWindowHiddenDeadline() === null) {
        enqueueStaggeredRestore(release)
        return
      }
      armReleasableWatch(nowMs)
      return
    }
    cancelStaggeredRestore(release)
    if (!release.released && isSyncActive()) {
      // Never collapse while DEC-2026 sync or buffered output is active; preserve real WebGL pixels until settled.
      release.unsubscribeSyncSettle ??= subscribeTerminalSyncSettle(release.terminalKey, () => {
        if (!isSyncActive()) {
          clearSyncSettleSubscription()
          syncHiddenState()
        }
      })
      if (!release.unsubscribeSyncSettle) {
        armTimer(nowMs + SYNC_FRAME_COLLAPSE_RETRY_MS)
      } else if (!release.syncWatchdogChecked) {
        release.syncWatchdogChecked = true
        armTimer(nowMs + SYNC_FRAME_WATCHDOG_CHECK_MS)
      }
      return
    }
    clearSyncSettleSubscription()
    cancelPendingRestoredCanvasSyncClose(release.terminalKey)
    if (canvas.width > 0 && canvas.height > 0 && release.lastDevicePixelSize === null) {
      release.lastDevicePixelSize = { width: canvas.width, height: canvas.height }
    }
    const wasAlreadyReleased = release.released
    release.released = true
    canvas.width = canvas.height = 0
    // Shrink atlases and suppress draws once per release cycle; subsequent hidden regrowth only recollapses the backing.
    if (!wasAlreadyReleased) {
      invokeBestEffort(onRelease)
    }
  }
  const armTimer = (deadline: number): void => {
    if (release.timer !== null && release.timerDeadline === deadline) {
      return
    }
    cancelTimer()
    release.timerDeadline = deadline
    release.timer = view.setTimeout(
      () => {
        release.timer = release.timerDeadline = null
        const currentDeadline = getEarliestHiddenDeadline(release)
        if (currentDeadline === null) {
          return
        }
        if (currentDeadline > Date.now()) {
          clearSyncSettleSubscription()
          armTimer(currentDeadline)
        } else {
          collapseBacking()
        }
      },
      Math.max(0, deadline - Date.now())
    )
  }
  const syncHiddenState = (): void => {
    const deadline = getEarliestHiddenDeadline(release)
    if (deadline === null) {
      clearSyncSettleSubscription()
      cancelTimer()
      if (!release.released) {
        cancelStaggeredRestore(release)
      } else if (isSurfaceVisible()) {
        restoreNow()
      } else if (!canRelease()) {
        enqueueStaggeredRestore(release)
      } else {
        cancelStaggeredRestore(release)
      }
      return
    }
    if (canvas.width === 0 && canvas.height === 0) {
      cancelTimer()
      if (release.released && !isWindowHiddenDeadlineExpired(Date.now()) && !canRelease()) {
        if (getWindowHiddenDeadline() === null) {
          enqueueStaggeredRestore(release)
        } else {
          armReleasableWatch(Date.now())
        }
      } else {
        cancelStaggeredRestore(release)
      }
      return
    }
    if (release.released || deadline <= Date.now()) {
      cancelTimer()
      collapseBacking()
      return
    }
    clearSyncSettleSubscription()
    armTimer(deadline)
  }
  const release: CanvasReleaseRecord = {
    terminalKey,
    view,
    cancelTimer,
    timer: null,
    timerDeadline: null,
    unsubscribeReleasable: null,
    unsubscribeSyncSettle: null,
    hasBox: false,
    occluded: initiallyOccluded,
    suspended: initiallySuspended,
    boxHiddenDeadline: now + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS,
    occludedDeadline: initiallyOccluded ? now + CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS : null,
    suspendedDeadline: initiallySuspended ? now + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS : null,
    syncWatchdogChecked: false,
    released: false,
    tracked: true,
    lastDevicePixelSize: null,
    canRelease,
    onBeforeRestore,
    syncHiddenState,
    isVisibleForRestore: () => getEarliestHiddenDeadline(release) === null && isSurfaceVisible(),
    restoreFromStaggeredQueue: () => {
      restoreNow()
      if (getEarliestHiddenDeadline(release) !== null) {
        armReleasableWatch(Date.now())
      }
    }
  }
  release.disconnectObservers = observeWebglCanvasGeometry(
    view,
    canvas,
    release,
    HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS
  )
  releasesByCanvas.set(canvas, release)
  trackWindowHiddenDeadline(release, HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS)
  syncHiddenState()
}

export function setWebglCanvasOccluded(canvas: HTMLCanvasElement, occluded: boolean): void {
  const release = releasesByCanvas.get(canvas)
  if (!release || release.occluded === occluded) {
    return
  }
  release.occluded = occluded
  release.occludedDeadline = occluded ? Date.now() + CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS : null
  release.syncHiddenState()
}

export function setWebglChatCoverOccluded(terminal: object, occluded: boolean): void {
  toggleWeakFlag(occludedTerminals, terminal, occluded)
  const canvas = canvasByTerminal.get(terminal)
  if (canvas) {
    setWebglCanvasOccluded(canvas, occluded)
  }
}

export function setWebglPaneSuspended(terminal: object, suspended: boolean): void {
  toggleWeakFlag(suspendedTerminals, terminal, suspended)
  const canvas = canvasByTerminal.get(terminal)
  const release = canvas ? releasesByCanvas.get(canvas) : undefined
  if (!release) {
    return
  }
  if (release.suspended === suspended) {
    if (!suspended && release.released) {
      release.syncHiddenState()
    }
    return
  }
  release.suspended = suspended
  release.suspendedDeadline = suspended ? Date.now() + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS : null
  release.syncHiddenState()
}

export function stopReleasingWebglCanvasBacking(canvas: HTMLCanvasElement): void {
  const release = releasesByCanvas.get(canvas)
  if (!release) {
    return
  }
  release.tracked = false
  cancelStaggeredRestore(release)
  cancelPendingRestoredCanvasSyncClose(release.terminalKey)
  release.unsubscribeSyncSettle?.()
  release.unsubscribeSyncSettle = null
  release.cancelTimer()
  release.disconnectObservers?.()
  if (release.released) {
    invokeBestEffort(release.onBeforeRestore)
  }
  if (release.terminalKey && canvasByTerminal.get(release.terminalKey) === canvas) {
    canvasByTerminal.delete(release.terminalKey)
  }
  releasesByCanvas.delete(canvas)
  untrackWindowHiddenDeadline(release)
}

export const isWebglCanvasBackingReleased = (canvas: HTMLCanvasElement): boolean =>
  releasesByCanvas.get(canvas)?.released === true

export const isTerminalWebglBackingReleased = (terminal: object): boolean => {
  const canvas = canvasByTerminal.get(terminal)
  return canvas ? isWebglCanvasBackingReleased(canvas) : false
}
