import type { Terminal } from '@xterm/xterm'
import { guardParserHandler } from '@/lib/pane-manager/terminal-protocol/terminal-parser-handler-guard'
import { isRecord } from '#shared/validation/record'

type InternalRendererControl = {
  hasRenderer: () => boolean
  setRenderer: (renderer: unknown) => void
  handleResize: ((cols: number, rows: number) => void) | null
  createRenderer: () => unknown
}

function getLiveCore(terminal: Terminal): Record<string, unknown> | null {
  if (!('_core' in terminal) || !isRecord(terminal._core)) {
    return null
  }
  const core = terminal._core
  if (isRecord(core._store) && core._store._isDisposed === true) {
    return null
  }
  return core
}

type AttachedTerminalRenderer = {
  _gl?: { isContextLost?: () => boolean }
  _rowContainer?: HTMLElement
  renderRows?: (start: number, end: number) => void
}

export function getAttachedTerminalRenderer(terminal: Terminal): AttachedTerminalRenderer | null {
  const service = getLiveCore(terminal)?._renderService
  const holder = isRecord(service) ? service._renderer : null
  const renderer = isRecord(holder) ? holder.value : null
  if (!isRecord(renderer) || typeof renderer.renderRows !== 'function') {
    return null
  }
  return isRecord(renderer._store) && renderer._store._isDisposed === true ? null : renderer
}

export function getActiveDomRenderer(terminal: Terminal): AttachedTerminalRenderer | null {
  const service = getLiveCore(terminal)?._renderService
  if (!isRecord(service) || service._isPaused !== false || service._needsFullRefresh === true) {
    return null
  }
  const renderer = getAttachedTerminalRenderer(terminal)
  return renderer?._gl === undefined && renderer?._rowContainer?.classList?.contains('xterm-rows')
    ? renderer
    : null
}

/** Defer DOM assembly under native chat while xterm keeps parsing, resizing and publishing render events. */
export function deferCoveredDomRows(terminal: Terminal): (() => void) | undefined {
  const renderer = getActiveDomRenderer(terminal)
  const service = getLiveCore(terminal)?._renderService
  if (
    !renderer ||
    Object.hasOwn(renderer, 'renderRows') ||
    !isRecord(service) ||
    typeof service.refreshRows !== 'function' ||
    terminal.modes.synchronizedOutputMode
  ) {
    return
  }
  const refresh = service.refreshRows
  let hiddenRows: WeakRef<HTMLElement> | undefined
  let first = Infinity
  let last = -1
  const defer = (start: number, end: number): void => {
    first = Math.min(first, start)
    last = Math.max(last, end)
  }
  const resume = (beforeSync = false): void => {
    const current = getAttachedTerminalRenderer(terminal)
    if (current?.renderRows !== defer) {
      return
    }
    delete current.renderRows
    // Synchronized frames need up-to-date rows, but layout can wait until chat closes.
    if (beforeSync && current._rowContainer && !current._rowContainer.hidden) {
      hiddenRows = new WeakRef(current._rowContainer)
      current._rowContainer.hidden = true
    }
    if (first <= last) {
      try {
        // Earlier edits in this same write are still pending in the parser's dirty range.
        refresh.call(service, beforeSync ? 0 : first, beforeSync ? terminal.rows - 1 : last, true)
      } catch {
        terminal.refresh(0, terminal.rows - 1)
      }
    }
  }
  // A reveal mid-frame must show the last complete frame, so hand back before DECSET 2026.
  const sync = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    guardParserHandler('chat-cover-decset', (params: (number | number[])[]) => {
      if (params.includes(2026)) {
        sync.dispose()
        resume(true)
      }
      return false
    })
  )
  if (!Reflect.set(renderer, 'renderRows', defer)) {
    sync.dispose()
    return
  }
  return () => {
    sync.dispose()
    const rows = hiddenRows?.deref()
    if (rows) {
      rows.hidden = false
    }
    resume()
  }
}

function getInternalRendererControl(terminal: Terminal): InternalRendererControl | null {
  const core = getLiveCore(terminal)
  if (!core) {
    return null
  }
  const renderService = core._renderService
  const createRenderer = core._createRenderer
  if (!isRecord(renderService) || typeof createRenderer !== 'function') {
    return null
  }
  const hasRenderer = renderService.hasRenderer
  const setRenderer = renderService.setRenderer
  if (typeof hasRenderer !== 'function' || typeof setRenderer !== 'function') {
    return null
  }
  const handleResize = renderService.handleResize
  return {
    hasRenderer: () => Boolean(hasRenderer.call(renderService)),
    setRenderer: (renderer: unknown) => {
      setRenderer.call(renderService, renderer)
    },
    handleResize:
      typeof handleResize === 'function'
        ? (cols: number, rows: number) => {
            handleResize.call(renderService, cols, rows)
          }
        : null,
    createRenderer: () => createRenderer.call(core)
  }
}

/**
 * Drops xterm's DOM renderer (3 <style> tags / 793 CSS rules + DOM rows per pane) while a pane
 * is hidden without WebGL. RenderService caches dimensions and null-guards all renderer calls.
 */
export function detachHiddenDomRenderer(terminal: Terminal): void {
  const control = getInternalRendererControl(terminal)
  if (!control) {
    return
  }
  if (control.hasRenderer()) {
    control.setRenderer(undefined)
  }
}

export function isHiddenDomRendererDetached(terminal: Terminal): boolean {
  const control = getInternalRendererControl(terminal)
  return control !== null && !control.hasRenderer()
}

// Tracks DOM panes preserved across same-worktree tab switches so later policy toggles (e.g. Gemini title gate) do not detach them.
const preservedHiddenDomPanes = new WeakSet<object>()

export function setPaneHiddenDomPreserved(pane: object, preserved: boolean): void {
  if (preserved) {
    preservedHiddenDomPanes.add(pane)
  } else {
    preservedHiddenDomPanes.delete(pane)
  }
}

export function isPaneHiddenDomPreserved(pane: object): boolean {
  return preservedHiddenDomPanes.has(pane)
}

/** Returns only the renderer created here so prewarm can release its own fallback. */
export function restoreDomRendererIfMissing(terminal: Terminal): object | null {
  const control = getInternalRendererControl(terminal)
  if (!control || control.hasRenderer()) {
    return null
  }
  const renderer = control.createRenderer()
  control.setRenderer(renderer)
  control.handleResize?.(terminal.cols, terminal.rows)
  return isRecord(renderer) ? renderer : null
}
