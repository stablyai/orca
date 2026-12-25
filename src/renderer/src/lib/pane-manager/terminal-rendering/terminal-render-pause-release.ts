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
    _writeBuffer?: { _writeBuffer?: unknown[]; _bufferOffset?: number }
    _inputHandler?: {
      onRequestRefreshRows?: (listener: (rows?: unknown) => void) => { dispose: () => void }
    }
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

const SYNC_PRESENT_WATCHDOG_CHECK_MS = 1_050
const pendingSyncPresents = new WeakMap<object, { cancel: () => void; presentNow: () => void }>()

export function cancelPendingSyncPresent(terminal: unknown): void {
  if (typeof terminal !== 'object' || terminal === null) {
    return
  }
  pendingSyncPresents.get(terminal)?.cancel()
}

/** A wake or restore must finish even if Chromium withholds xterm's animation frame. */
export function presentWhenSyncCloses(
  terminal: object,
  view: Window & typeof globalThis,
  presentNow: () => void
): void {
  const pending = pendingSyncPresents.get(terminal)
  if (!isSynchronizedOutputHeld(terminal)) {
    pending?.cancel()
    return
  }
  if (pending) {
    // A settled wake sweep can update the pane without postponing the original watchdog.
    pending.presentNow = presentNow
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
    if (pendingSyncPresents.get(terminal)?.cancel === cleanup) {
      pendingSyncPresents.delete(terminal)
    }
  }

  const request = { cancel: cleanup, presentNow }
  const finishIfSettled = (): boolean => {
    if (disposed || isSynchronizedOutputHeld(terminal)) {
      return false
    }
    cleanup()
    request.presentNow()
    return true
  }

  const checkWatchdog = (): void => {
    if (disposed || finishIfSettled()) {
      return
    }
    timer = view.setTimeout(checkWatchdog, SYNC_PRESENT_WATCHDOG_CHECK_MS)
  }

  // DEC reset requests a refresh before the parser can open and erase the next frame in the same write.
  const input = observable._core?._inputHandler
  if (typeof input?.onRequestRefreshRows === 'function') {
    disposables.push(input.onRequestRefreshRows(finishIfSettled))
  }
  if (typeof observable.onWriteParsed === 'function') {
    disposables.push(observable.onWriteParsed(finishIfSettled))
  }
  if (typeof observable.onRender === 'function') {
    disposables.push(observable.onRender(() => cleanup()))
  }
  pendingSyncPresents.set(terminal, request)
  checkWatchdog()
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
  return service !== null && !service._isPaused && presentFullViewportNow(terminal)
}

/** Wake and canvas restore cannot rely on rAF. RenderService still buffers rows during DEC 2026. */
export function presentFullViewportNow(terminal: unknown): boolean {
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
  // Drop only the queued rows covered by this paint. A held frame still needs its refresh.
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

/** True while rows wait for xterm's next animation-frame paint. */
export function hasQueuedPaint(terminal: unknown): boolean {
  return getRenderService(terminal)?._renderDebouncer?._rowStart !== undefined
}

/** Called from a parser handler: the write xterm is parsing, and whether it is the last one it holds. */
export function readWriteBeingParsed(terminal: unknown): { data: string; isLast: boolean } | null {
  const buffer = (terminal as TerminalWithRenderService | null)?._core?._writeBuffer
  const { _writeBuffer: writes, _bufferOffset: offset } = buffer ?? {}
  const data = writes?.[offset ?? -1]
  return typeof data === 'string' ? { data, isLast: writes?.length === (offset ?? 0) + 1 } : null
}

/** Reports the rows each parsed write changed; `undefined` asks for a full refresh, as DEC 2026 reset does. Null if xterm lacks the event. */
export function onRowsNeedRefresh(
  terminal: unknown,
  listener: (rows?: unknown) => void
): { dispose: () => void } | null {
  const input = (terminal as TerminalWithRenderService | null)?._core?._inputHandler
  return input?.onRequestRefreshRows?.(listener) ?? null
}

/** A new or resized WebGL canvas holds no frame to keep, so DEC 2026 must not leave it blank until the frame closes. A paused one paints on its reveal present instead. */
export function presentEmptiedCanvas(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  // A fit or DPR repair during recovery must respect a new observer pause.
  if (typeof terminal === 'object' && terminal && pendingSyncPresents.has(terminal)) {
    return !service._isPaused && presentFullViewportNow(terminal)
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
