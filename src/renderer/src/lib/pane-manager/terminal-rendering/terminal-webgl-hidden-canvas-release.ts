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
  toggleWeakFlag,
  type CanvasReleaseRecord
} from './terminal-webgl-canvas-observers'
import {
  cancelPendingSyncRestore,
  captureCoherentViewportSnapshot,
  clearCoherentViewportSnapshot
} from './terminal-webgl-coherent-viewport-snapshot'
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
const MAX_SYNC_FRAME_COLLAPSE_DEFER_MS = 2_000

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
  const onRelease = typeof hooks === 'function' ? hooks : hooks?.onRelease
  const onBeforeRestore = typeof hooks === 'function' ? undefined : hooks?.onBeforeRestore
  const isSynchronizedFrameActive =
    typeof hooks === 'function' ? undefined : hooks?.isSynchronizedFrameActive
  const isSurfaceVisible =
    (typeof hooks === 'function' ? undefined : hooks?.isVisible) ?? (() => true)
  const view = canvas.ownerDocument.defaultView
  if (!view?.ResizeObserver || !view.MutationObserver || releasesByCanvas.has(canvas)) {
    return
  }
  if (terminalKey) {
    canvasByTerminal.set(terminalKey, canvas)
  }
  const now = Date.now()
  const initiallyOccluded = terminalKey ? occludedTerminals.has(terminalKey) : false
  const initiallySuspended = terminalKey ? suspendedTerminals.has(terminalKey) : false
  const clearReleasableSubscription = (): void => {
    release.unsubscribeReleasable?.()
    release.unsubscribeReleasable = null
  }
  const cancelTimer = (): void => {
    clearReleasableSubscription()
    if (release.timer !== null) {
      view.clearTimeout(release.timer)
    }
    release.timer = release.timerDeadline = null
  }
  const restoreNow = (): void => {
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
    const syncActive = isSynchronizedFrameActive
      ? isSynchronizedFrameActive()
      : isTerminalSynchronizedOutputActive(release.terminalKey)
    if (!release.released && syncActive) {
      release.syncDeferStartedAt ??= nowMs
      if (nowMs - release.syncDeferStartedAt < MAX_SYNC_FRAME_COLLAPSE_DEFER_MS) {
        armTimer(nowMs + SYNC_FRAME_COLLAPSE_RETRY_MS)
        return
      }
    }
    release.syncDeferStartedAt = null
    cancelPendingSyncRestore(release.terminalKey)
    if (canvas.width > 0 && canvas.height > 0 && release.lastDevicePixelSize === null) {
      release.lastDevicePixelSize = { width: canvas.width, height: canvas.height }
    }
    const wasAlreadyReleased = release.released
    if (!wasAlreadyReleased && !syncActive) {
      captureCoherentViewportSnapshot(release.terminalKey)
    }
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
          release.syncDeferStartedAt = null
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
      release.syncDeferStartedAt = null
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
    release.syncDeferStartedAt = null
    armTimer(deadline)
  }
  const release: CanvasReleaseRecord = {
    terminalKey,
    view,
    cancelTimer,
    timer: null,
    timerDeadline: null,
    unsubscribeReleasable: null,
    hasBox: false,
    occluded: initiallyOccluded,
    suspended: initiallySuspended,
    boxHiddenDeadline: now + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS,
    occludedDeadline: initiallyOccluded ? now + CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS : null,
    suspendedDeadline: initiallySuspended ? now + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS : null,
    syncDeferStartedAt: null,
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

/** Marks a terminal's WebGL canvas occluded by an opaque Native Chat cover so its GPU backing/atlas release without destroying the context. */
export function setWebglChatCoverOccluded(terminal: object, occluded: boolean): void {
  toggleWeakFlag(occludedTerminals, terminal, occluded)
  const canvas = canvasByTerminal.get(terminal)
  if (canvas) {
    setWebglCanvasOccluded(canvas, occluded)
  }
}

/** Marks a terminal pane suspended so hidden surfaces with non-zero CSS boxes still release GPU backing after the idle delay. */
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
  clearCoherentViewportSnapshot(release.terminalKey)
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
