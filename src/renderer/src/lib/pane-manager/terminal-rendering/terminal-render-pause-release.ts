/** Visible reveal can beat IntersectionObserver, leaving refresh swallowed behind pause/full-refresh latches and stale rows until selection. Release the pause and repaint; the next observer callback resumes authority. Guard private members so upgrades fall back to normal refresh without throwing. */

type MaybeWebglRenderer = {
  renderRows?: (start: number, end: number) => void
}

type MaybePausableRenderService = {
  _isPaused?: boolean
  _needsFullRefresh?: boolean
  _pausedResizeTask?: { flush?: () => void } | null
  refreshRows?: (start: number, end: number, sync?: boolean) => void
  _renderDebouncer?: { _rowStart?: number; _rowEnd?: number }
  _renderer?: { value?: MaybeWebglRenderer | null } | MaybeWebglRenderer | null
}

type PausableRenderService = MaybePausableRenderService & {
  refreshRows: (start: number, end: number, sync?: boolean) => void
}

type TerminalWithRenderService = {
  rows?: number
  _core?: {
    _renderService?: MaybePausableRenderService
    _inputHandler?: { onRequestRefreshRows?: (listener: () => void) => { dispose: () => void } }
    coreService?: { decPrivateModes?: { synchronizedOutput?: boolean } }
    _coreService?: { decPrivateModes?: { synchronizedOutput?: boolean } }
  }
}

/** Flush the renderer resize parked while paused before clearing full-refresh latches; only the observer normally flushes it, and presenting old canvas/model geometry produces fragments/bars until resize. */
function releaseRenderPause(service: PausableRenderService): void {
  // Clear the full-refresh latch as serviced to avoid a duplicate observer repaint.
  service._isPaused = false
  service._needsFullRefresh = false
  try {
    service._pausedResizeTask?.flush?.()
  } catch {
    // Why: a resize that throws mid-dispose must not block the present.
  }
}

function getRenderService(terminal: unknown): PausableRenderService | null {
  const service = (terminal as TerminalWithRenderService | null)?._core?._renderService
  return service && typeof service.refreshRows === 'function'
    ? (service as PausableRenderService)
    : null
}

/** If paused, release the latch and synchronously present the full viewport. False leaves normal refresh to callers when unpaused or internals are unavailable. */
export function forceRepaintThroughRenderPause(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  if (!service || service._isPaused !== true) {
    return false
  }

  const rows = (terminal as TerminalWithRenderService).rows
  if (typeof rows !== 'number' || rows < 1) {
    return false
  }

  releaseRenderPause(service)
  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    return false
  }
}

type RenderObservableTerminal = {
  onRender?: (listener: () => void) => { dispose: () => void }
  onWriteParsed?: (listener: () => void) => { dispose: () => void }
}

const SYNC_RESTORE_WATCHDOG_CHECK_MS = 1_050
const pendingRestoredSyncCloses = new WeakMap<object, () => void>()

export function cancelPendingRestoredCanvasSyncClose(terminal: unknown): void {
  if (typeof terminal !== 'object' || terminal === null) {
    return
  }
  const cleanup = pendingRestoredSyncCloses.get(terminal)
  if (!cleanup) {
    return
  }
  pendingRestoredSyncCloses.delete(terminal)
  cleanup()
}

/** Keep a restored canvas in sync until xterm completes a frame or its own watchdog releases the hold. */
export function holdRestoredCanvasUntilSyncCloses(
  terminal: unknown,
  view: Window & typeof globalThis,
  presentNow: () => void
): void {
  cancelPendingRestoredCanvasSyncClose(terminal)
  presentNow()
  if (typeof terminal !== 'object' || terminal === null || !isSynchronizedOutputHeld(terminal)) {
    return
  }
  const observable: RenderObservableTerminal & TerminalWithRenderService = terminal
  let disposed = false
  let timer: number | null = null
  const disposables: { dispose: () => void }[] = []

  const cleanup = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    if (timer !== null) {
      view.clearTimeout(timer)
      timer = null
    }
    for (const d of disposables) {
      try {
        d.dispose()
      } catch {}
    }
    disposables.length = 0
    if (pendingRestoredSyncCloses.get(terminal) === cleanup) {
      pendingRestoredSyncCloses.delete(terminal)
    }
  }

  const finishIfSettled = (): boolean => {
    if (disposed || isSynchronizedOutputHeld(terminal)) {
      return false
    }
    cleanup()
    presentNow()
    return true
  }

  const checkAfterParse = (): void => {
    if (disposed || finishIfSettled()) {
      return
    }
    if (timer !== null) {
      view.clearTimeout(timer)
    }
    timer = view.setTimeout(checkAfterParse, SYNC_RESTORE_WATCHDOG_CHECK_MS)
  }

  // DEC reset requests a refresh before the parser can open and erase the next frame in the same write.
  const input = observable._core?._inputHandler
  if (typeof input?.onRequestRefreshRows === 'function') {
    disposables.push(input.onRequestRefreshRows(finishIfSettled))
  }
  if (typeof observable.onWriteParsed === 'function') {
    disposables.push(observable.onWriteParsed(checkAfterParse))
  }
  if (typeof observable.onRender === 'function') {
    disposables.push(observable.onRender(() => cleanup()))
  }
  pendingRestoredSyncCloses.set(terminal, cleanup)
  checkAfterParse()
}

// Terminals whose WebGL canvas was emptied while paused, mapped to the render listener that clears the mark.
const unpaintedCanvasTerminals = new WeakMap<object, { dispose: () => void }>()

function hasUnpaintedCanvas(terminal: unknown): terminal is object {
  return typeof terminal === 'object' && terminal !== null && unpaintedCanvasTerminals.has(terminal)
}

function forgetUnpaintedCanvas(terminal: unknown): void {
  if (typeof terminal !== 'object' || terminal === null) {
    return
  }
  unpaintedCanvasTerminals.get(terminal)?.dispose()
  unpaintedCanvasTerminals.delete(terminal)
}

function rememberUnpaintedCanvas(terminal: unknown): void {
  if (typeof terminal !== 'object' || terminal === null || unpaintedCanvasTerminals.has(terminal)) {
    return
  }
  const observable: RenderObservableTerminal = terminal
  if (typeof observable.onRender !== 'function') {
    return
  }
  unpaintedCanvasTerminals.set(
    terminal,
    observable.onRender(() => forgetUnpaintedCanvas(terminal))
  )
}

/** Preserve the coherent canvas through DEC 2026; RenderService waits for frame close with xterm’s bounded safety timeout. */
export function requestFullViewportPresent(terminal: unknown): boolean {
  if (hasUnpaintedCanvas(terminal)) {
    // Nothing coherent to preserve: the canvas was emptied while paused and has not painted since.
    return forceFullViewportPresent(terminal)
  }
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  const rows = (terminal as TerminalWithRenderService).rows
  if (typeof rows !== 'number' || rows < 1) {
    return false
  }

  const paused = service._isPaused === true
  if (!paused && !isSynchronizedOutputHeld(terminal)) {
    return false
  }

  if (paused) {
    releaseRenderPause(service)
  }

  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    return false
  }
}

function getRenderer(service: MaybePausableRenderService): MaybeWebglRenderer | null {
  const holder = service._renderer
  if (!holder) {
    return null
  }
  if (typeof (holder as MaybeWebglRenderer).renderRows === 'function') {
    return holder as MaybeWebglRenderer
  }
  const wrapped = (holder as { value?: MaybeWebglRenderer | null }).value
  return wrapped ?? null
}

export function isSynchronizedOutputHeld(terminal: unknown): boolean {
  const core = (terminal as TerminalWithRenderService)._core
  return (
    (core?.coreService?.decPrivateModes ?? core?._coreService?.decPrivateModes)
      ?.synchronizedOutput === true
  )
}

/** Paints an unpaused viewport now: a replacement canvas is blank until it paints, and a DEC 2026 frame parsed before a scheduled paint would hold it blank until the frame closes. */
export function paintReplacementCanvasNow(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  const rows = (terminal as TerminalWithRenderService | null)?.rows
  if (!service || service._isPaused === true || typeof rows !== 'number' || rows < 1) {
    return false
  }
  // This paint covers the full refresh attach queued; drop it first so the next frame repaints only what the paint itself requests (selection restore, later output).
  const debouncer = service._renderDebouncer
  const queued = debouncer && { start: debouncer._rowStart, end: debouncer._rowEnd }
  if (debouncer) {
    debouncer._rowStart = undefined
    debouncer._rowEnd = undefined
  }
  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    // A pane disposed mid-rebuild keeps its scheduled refresh.
    if (debouncer && queued) {
      debouncer._rowStart = queued.start
      debouncer._rowEnd = queued.end
    }
    return false
  }
}

/** Presents a restored hidden canvas synchronously when idle, or hands full-viewport repaint to xterm's DEC-2026 handler so restore never paints an erased mid-frame buffer before frame close or watchdog expiry. */
export function presentRestoredReleasedCanvas(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  const rows = (terminal as TerminalWithRenderService | null)?.rows
  if (!service || typeof rows !== 'number' || rows < 1) {
    return false
  }
  // Clear stale unpainted marks so follow-up reveal presents do not bypass DEC-2026 while xterm holds the frame.
  forgetUnpaintedCanvas(terminal)
  if (service._isPaused === true) {
    releaseRenderPause(service)
  }
  const syncHeld = isSynchronizedOutputHeld(terminal)
  const debouncer = !syncHeld ? service._renderDebouncer : undefined
  const queued = debouncer && { start: debouncer._rowStart, end: debouncer._rowEnd }
  if (debouncer) {
    debouncer._rowStart = undefined
    debouncer._rowEnd = undefined
  }
  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    if (debouncer && queued) {
      debouncer._rowStart = queued.start
      debouncer._rowEnd = queued.end
    }
    return false
  }
}

/** A new or resized WebGL canvas holds no frame to keep, so DEC 2026 must not leave it blank until the frame closes. A paused one paints on its reveal present instead. */
export function presentEmptiedCanvas(terminal: unknown): boolean {
  // A fit or DPR repair can empty the backing again before the first complete restored frame.
  if (typeof terminal === 'object' && terminal && pendingRestoredSyncCloses.has(terminal)) {
    return presentRestoredReleasedCanvas(terminal)
  }
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  if (service._isPaused === true) {
    rememberUnpaintedCanvas(terminal)
    return false
  }
  if (!isSynchronizedOutputHeld(terminal)) {
    return false
  }
  return forceFullViewportPresent(terminal)
}

/** Force a full present through pause/DEC 2026 only for held keystroke echo, replay hold-cap expiry, or a released, new or resized canvas (no coherent frame left to keep). Mid-frame painting exposes unfinished TUIs (#32198); reveal/recovery use requestFullViewportPresent. Normal unpaused paint falls back to refresh: direct first-splash renderRows precedes stable cell metrics and leaves a 1px gutter. */
export function forceFullViewportPresent(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  const rows = (terminal as TerminalWithRenderService).rows
  if (typeof rows !== 'number' || rows < 1) {
    return false
  }

  const paused = service._isPaused === true
  const syncHeld = isSynchronizedOutputHeld(terminal)
  if (!paused && !syncHeld) {
    return false
  }

  if (paused) {
    releaseRenderPause(service)
  }

  const renderer = getRenderer(service)
  try {
    // New tabs can still be observer-paused; use refreshRows for its dimension clamp to avoid a 1px gutter. Only DEC 2026 requires direct renderRows.
    if (syncHeld && typeof renderer?.renderRows === 'function') {
      renderer.renderRows(0, rows - 1)
      // renderRows skips onRender; any forced paint fills the canvas, so only one may land mid-frame.
      forgetUnpaintedCanvas(terminal)
      return true
    }
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    // Keep pause cleared so the caller’s refresh fallback is not swallowed while waiting for IntersectionObserver.
    return false
  }
}
