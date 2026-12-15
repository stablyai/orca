import {
  getEarliestHiddenDeadline,
  getWindowHiddenDeadline,
  invokeBestEffort,
  isTerminalSynchronizedOutputActive,
  isWindowHiddenDeadlineExpired,
  trackWindowHiddenDeadline,
  untrackWindowHiddenDeadline
} from './terminal-webgl-window-hidden-deadline'
export {
  createHiddenWebglReleaseHooks,
  releaseHiddenWebglResources,
  restoreWebglRendererAfterRelease,
  shrinkHiddenWebglAtlasTextures,
  suppressWebglRendererWhileReleased
} from './terminal-webgl-atlas-shrink'

// Why: reallocating the backing on reveal costs about one frame, so only terminals left hidden this long pay it.
export const HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS = 30_000
// Rapid chat <-> terminal toggles within 5s stay zero-allocation; longer chat sessions free the occluded GPU surfaces.
export const CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS = 5_000
// Defer collapse briefly while DEC-2026 synchronized output is active so window restore never paints an erased mid-frame buffer; bounded above xterm's 1s safety flush.
const SYNC_FRAME_COLLAPSE_RETRY_MS = 250
const MAX_SYNC_FRAME_COLLAPSE_DEFER_MS = 2_000

type CanvasRelease = {
  terminalKey?: object
  view: Window & typeof globalThis
  resize: ResizeObserver
  mutation: MutationObserver
  timer: number | null
  timerDeadline: number | null
  unsubscribeReleasable: (() => void) | null
  // A zero-size element yields no initial ResizeObserver entry, so "no box" is the default until one reports.
  hasBox: boolean
  occluded: boolean
  suspended: boolean
  boxHiddenDeadline: number | null
  occludedDeadline: number | null
  suspendedDeadline: number | null
  syncDeferStartedAt: number | null
  released: boolean
  lastDevicePixelSize: { width: number; height: number } | null
  onBeforeRestore?: () => void
  syncHiddenState: () => void
}

const releasesByCanvas = new WeakMap<HTMLCanvasElement, CanvasRelease>()
const canvasByTerminal = new WeakMap<object, HTMLCanvasElement>()
const occludedTerminals = new WeakSet<object>()
const suspendedTerminals = new WeakSet<object>()

type CanvasReleaseHooks =
  | (() => void)
  | {
      onRelease?: () => void
      onBeforeRestore?: () => void
      isSynchronizedFrameActive?: () => boolean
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
    release.timer = null
    release.timerDeadline = null
  }
  const restoreNow = (): void => {
    release.released = false
    invokeBestEffort(onBeforeRestore)
    restore(release.lastDevicePixelSize)
  }
  const collapseBacking = (): void => {
    const nowMs = Date.now()
    const windowDeadline = getWindowHiddenDeadline()
    // Worktree hover/neighbor prewarm cannot override an expired whole-window hide/minimize deadline.
    if (!isWindowHiddenDeadlineExpired(nowMs) && !canRelease()) {
      if (release.released) {
        restoreNow()
      }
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
      return
    }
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
    if (canvas.width > 0 && canvas.height > 0 && release.lastDevicePixelSize === null) {
      release.lastDevicePixelSize = { width: canvas.width, height: canvas.height }
    }
    const wasAlreadyReleased = release.released
    release.released = true
    canvas.width = 0
    canvas.height = 0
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
        release.timer = null
        release.timerDeadline = null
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
      if (release.released) {
        restoreNow()
      }
      return
    }
    if (canvas.width === 0 && canvas.height === 0) {
      cancelTimer()
      // Unminimizing while a non-releasable worktree prewarm still holds a non-window deadline must restore the 0x0 canvas.
      if (release.released && !isWindowHiddenDeadlineExpired(Date.now()) && !canRelease()) {
        collapseBacking()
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
  const release: CanvasRelease = {
    terminalKey,
    view,
    resize: new view.ResizeObserver((entries) => {
      const entry = entries.at(-1)
      const box = entry?.contentRect
      const nextHasBox = Boolean(box && (box.width > 0 || box.height > 0))
      if (nextHasBox !== release.hasBox) {
        release.hasBox = nextHasBox
        release.boxHiddenDeadline = nextHasBox
          ? null
          : Date.now() + HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS
      }
      const devicePixels = entry?.devicePixelContentBoxSize?.[0]
      if (devicePixels && (devicePixels.inlineSize > 0 || devicePixels.blockSize > 0)) {
        release.lastDevicePixelSize = {
          width: devicePixels.inlineSize,
          height: devicePixels.blockSize
        }
      }
      syncHiddenState()
    }),
    // Why: a resize while hidden regrows the backing without a box change, so no resize entry follows.
    mutation: new view.MutationObserver(() => {
      if (canvas.width > 0 && canvas.height > 0) {
        release.lastDevicePixelSize = { width: canvas.width, height: canvas.height }
        // Heavy resume fit can resize and paint before ResizeObserver reports the restored box; avoid collapsing a live reveal frame.
        if (!release.hasBox && canvas.isConnected && canvas.getClientRects?.().length > 0) {
          release.hasBox = true
          release.boxHiddenDeadline = null
        }
      }
      syncHiddenState()
    }),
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
    lastDevicePixelSize: null,
    onBeforeRestore,
    syncHiddenState
  }
  release.resize.observe(canvas)
  release.mutation.observe(canvas, { attributeFilter: ['width', 'height'] })
  releasesByCanvas.set(canvas, release)
  trackWindowHiddenDeadline(release, HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS)
  // Attached while hidden: a boxless canvas gets no initial resize entry; one with a box cancels this.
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

function setTerminalFlag(set: WeakSet<object>, terminal: object, active: boolean): void {
  if (active) {
    set.add(terminal)
  } else {
    set.delete(terminal)
  }
}

/** Marks a terminal's WebGL canvas occluded by an opaque Native Chat cover so its GPU backing/atlas release without destroying the context. */
export function setWebglChatCoverOccluded(terminal: object, occluded: boolean): void {
  setTerminalFlag(occludedTerminals, terminal, occluded)
  const canvas = canvasByTerminal.get(terminal)
  if (canvas) {
    setWebglCanvasOccluded(canvas, occluded)
  }
}

/** Marks a terminal pane suspended so hidden surfaces with non-zero CSS boxes (e.g. screencast-retained worktrees) still release GPU backing after the idle delay. */
export function setWebglPaneSuspended(terminal: object, suspended: boolean): void {
  setTerminalFlag(suspendedTerminals, terminal, suspended)
  const canvas = canvasByTerminal.get(terminal)
  const release = canvas ? releasesByCanvas.get(canvas) : undefined
  if (!release || release.suspended === suspended) {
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
  release.unsubscribeReleasable?.()
  release.unsubscribeReleasable = null
  if (release.timer !== null) {
    release.view.clearTimeout(release.timer)
  }
  release.timer = null
  release.timerDeadline = null
  release.resize.disconnect()
  release.mutation.disconnect()
  if (release.released) {
    invokeBestEffort(release.onBeforeRestore)
  }
  if (release.terminalKey && canvasByTerminal.get(release.terminalKey) === canvas) {
    canvasByTerminal.delete(release.terminalKey)
  }
  releasesByCanvas.delete(canvas)
  untrackWindowHiddenDeadline(release)
}

export function isWebglCanvasBackingReleased(canvas: HTMLCanvasElement): boolean {
  return releasesByCanvas.get(canvas)?.released === true
}

export function isTerminalWebglBackingReleased(terminal: object): boolean {
  const canvas = canvasByTerminal.get(terminal)
  return canvas ? isWebglCanvasBackingReleased(canvas) : false
}
