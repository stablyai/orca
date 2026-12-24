import type { Terminal } from '@xterm/xterm'

type InternalRendererControl = {
  hasRenderer: () => boolean
  setRenderer: (renderer: unknown) => void
  handleResize: ((cols: number, rows: number) => void) | null
  createRenderer: () => unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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

const resumeDomRows = new WeakMap<AttachedTerminalRenderer, () => void>()

/** Only defer DOM assembly. xterm still owns parsing, resize, render events and synchronized output. */
export function setDomChatCoverOccluded(terminal: Terminal, covered: boolean): void {
  const renderer = getAttachedTerminalRenderer(terminal)
  if (!renderer || renderer._gl !== undefined) {
    return
  }
  if (!covered) {
    const resume = resumeDomRows.get(renderer)
    resumeDomRows.delete(renderer)
    resume?.()
    return
  }
  const service = getLiveCore(terminal)?._renderService
  if (
    resumeDomRows.has(renderer) ||
    !renderer._rowContainer?.classList?.contains('xterm-rows') ||
    !renderer.renderRows ||
    !isRecord(service) ||
    typeof service.refreshRows !== 'function'
  ) {
    return
  }
  const refresh = service.refreshRows
  const original = renderer.renderRows
  const hadOwn = Object.hasOwn(renderer, 'renderRows')
  let first = Infinity
  let last = -1
  const defer = (start: number, end: number): void => {
    first = Math.min(first, start)
    last = Math.max(last, end)
  }
  if (!Reflect.set(renderer, 'renderRows', defer)) {
    return
  }
  resumeDomRows.set(renderer, () => {
    if (renderer.renderRows !== defer) {
      return
    }
    if (hadOwn) {
      renderer.renderRows = original
    } else {
      delete renderer.renderRows
    }
    if (first <= last) {
      // Refresh synchronously before reveal, respecting observer pause and DEC 2026.
      try {
        refresh.call(service, first, last, true)
      } catch {
        terminal.refresh(0, terminal.rows - 1)
      }
    }
  })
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
