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
  reconcileVisibleCanvasBox,
  subscribeTerminalSyncSettle,
  toggleWeakFlag,
  type CanvasReleaseHooks,
  type CanvasReleaseRecord
} from './terminal-webgl-canvas-observers'
import { cancelPendingSyncPresent } from './terminal-render-pause-release'
import { startHiddenWebglFrontBufferFlush } from './terminal-webgl-front-buffer-flush'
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

const releasesByCanvas = new WeakMap<HTMLCanvasElement, CanvasReleaseRecord>()
const canvasByTerminal = new WeakMap<object, HTMLCanvasElement>()
const occludedTerminals = new WeakSet<object>()
const suspendedTerminals = new WeakSet<object>()

function settleReleasedHiddenCanvas(
  canvas: HTMLCanvasElement,
  view: Window & typeof globalThis,
  getWebglContext: (() => WebGL2RenderingContext | undefined) | undefined,
  release: CanvasReleaseRecord
): void {
  if (!release.released || release.flushingFrontBuffer) {
    return
  }
  if (canvas.width !== 0 || canvas.height !== 0) {
    canvas.width = canvas.height = 0
  }
  startHiddenWebglFrontBufferFlush(canvas, view, getWebglContext?.(), release)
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
  const getWebglContext = hookObj?.getWebglContext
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
    release.syncSettle?.dispose()
    release.syncSettle = null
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
  const settleReleased = (): void =>
    settleReleasedHiddenCanvas(canvas, view, getWebglContext, release)
  const restoreNow = (): void => {
    release.cancelFrontBufferFlush?.()
    release.frontBufferFlushed = false
    release.frontBufferFlushRegrowthRetries = 0
    clearSyncSettleSubscription()
    cancelStaggeredRestore(release)
    if (release.released || release.atlasShrunk) {
      release.released = false
      invokeBestEffort(onBeforeRestore)
    }
    release.atlasShrunk = false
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
      release.cancelFrontBufferFlush?.()
      if (release.released && getWindowHiddenDeadline() === null) {
        enqueueStaggeredRestore(release)
        return
      }
      armReleasableWatch(nowMs)
      return
    }
    cancelStaggeredRestore(release)
    if (release.flushingFrontBuffer) {
      return
    }
    if (!release.released && isSyncActive()) {
      // An observer-paused DEC frame can outlive xterm's watchdog. Keep the pixels but free glyph uploads.
      if (!release.atlasShrunk && hookObj?.onSyncHold) {
        release.atlasShrunk = true
        invokeBestEffort(hookObj.onSyncHold)
      }
      release.syncSettle ??= subscribeTerminalSyncSettle(
        release.terminalKey,
        view,
        isSyncActive,
        () => {
          clearSyncSettleSubscription()
          syncHiddenState()
        }
      )
      if (release.syncSettle) {
        release.syncSettle.arm()
      } else {
        armTimer(nowMs + SYNC_FRAME_COLLAPSE_RETRY_MS)
      }
      return
    }
    clearSyncSettleSubscription()
    cancelPendingSyncPresent(release.terminalKey)
    const wasAlreadyReleased = release.released
    release.released = true
    canvas.width = canvas.height = 0
    // Shrink atlases and suppress draws once per release cycle; subsequent hidden regrowth only recollapses the backing.
    if (!wasAlreadyReleased) {
      invokeBestEffort(onRelease)
    }
    settleReleased()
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
        syncHiddenState()
      },
      Math.max(0, deadline - Date.now())
    )
  }
  const syncHiddenState = (): void => {
    const boxExpired = release.boxHiddenDeadline !== null && release.boxHiddenDeadline <= Date.now()
    if (boxExpired && !release.suspended && isSurfaceVisible()) {
      reconcileVisibleCanvasBox(canvas, release)
    }
    const deadline = getEarliestHiddenDeadline(release)
    if (deadline === null) {
      clearSyncSettleSubscription()
      cancelTimer()
      if ((release.released || release.atlasShrunk) && isSurfaceVisible()) {
        restoreNow()
      } else if (release.released && !canRelease()) {
        release.cancelFrontBufferFlush?.()
        enqueueStaggeredRestore(release)
      } else {
        cancelStaggeredRestore(release)
        settleReleased()
      }
      return
    }
    if (release.flushingFrontBuffer && getWindowHiddenDeadline() !== null) {
      release.cancelFrontBufferFlush?.()
    }
    if (release.flushingFrontBuffer || (canvas.width === 0 && canvas.height === 0)) {
      cancelTimer()
      if (release.released && !isWindowHiddenDeadlineExpired(Date.now()) && !canRelease()) {
        release.cancelFrontBufferFlush?.()
        if (getWindowHiddenDeadline() === null) {
          enqueueStaggeredRestore(release)
        } else {
          armReleasableWatch(Date.now())
        }
      } else {
        cancelStaggeredRestore(release)
        settleReleased()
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
    cancelFrontBufferFlush: null,
    timer: null,
    timerDeadline: null,
    unsubscribeReleasable: null,
    syncSettle: null,
    hasBox: false,
    flushingFrontBuffer: false,
    flushParent: null,
    occluded: initiallyOccluded,
    suspended: initiallySuspended,
    boxHiddenDeadline: now + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS,
    occludedDeadline: initiallyOccluded ? now + CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS : null,
    suspendedDeadline: initiallySuspended ? now + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS : null,
    atlasShrunk: false,
    released: false,
    frontBufferFlushed: false,
    frontBufferFlushRegrowthRetries: 0,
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
  if (suspended) {
    cancelPendingSyncPresent(terminal)
  }
  toggleWeakFlag(suspendedTerminals, terminal, suspended)
  const canvas = canvasByTerminal.get(terminal)
  const release = canvas ? releasesByCanvas.get(canvas) : undefined
  if (!release) {
    return
  }
  if (release.suspended === suspended) {
    if (!suspended && (!release.hasBox || release.released || release.atlasShrunk)) {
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
  release.cancelFrontBufferFlush?.()
  cancelStaggeredRestore(release)
  cancelPendingSyncPresent(release.terminalKey)
  release.syncSettle?.dispose()
  release.syncSettle = null
  release.cancelTimer()
  release.disconnectObservers?.()
  if (release.released || release.atlasShrunk) {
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
