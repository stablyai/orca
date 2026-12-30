import type { ManagedPane } from '../pane-manager-types'
import { recordTerminalWebglDiagnostic } from '../../../../../shared/terminal/diagnostics/terminal-webgl-diagnostics'
import { presentPaneViewport } from './pane-viewport-present'
import { presentEmptiedCanvas } from './terminal-render-pause-release'
import { isWebglCanvasBackingReleased } from './terminal-webgl-hidden-canvas-release'

// Hidden-time DPR changes can evade WebGL’s device-pixel observer, leaving stale-scale canvas backing (e.g. 2160px for 1080 CSS pixels at DPR 1). Use xterm’s resize path to recompute device dimensions/backing at current DPR.
type XtermRendererInternals = {
  _canvas?: HTMLCanvasElement
  _devicePixelRatio?: number
  _gl?: { canvas?: HTMLCanvasElement }
  dimensions?: {
    device?: { canvas?: { width?: number; height?: number } }
  }
  handleDevicePixelRatioChange?: () => void
  handleResize?: (cols: number, rows: number) => void
}

// 'released': the hidden backing was collapsed and its reveal restore resizes at the current DPR, so callers treat it as current.
export type PaneWebglCanvasDprRepairState = 'current' | 'deferred' | 'released' | 'repaired'

function getXtermRenderer(pane: ManagedPane): XtermRendererInternals | undefined {
  return (
    pane.terminal as unknown as {
      _core?: { _renderService?: { _renderer?: { value?: XtermRendererInternals } } }
    }
  )._core?._renderService?._renderer?.value
}

export function getPaneWebglDpr(pane: ManagedPane): number | undefined {
  return getXtermRenderer(pane)?._devicePixelRatio
}

type PixelSize = { width: number; height: number }

/** xterm rounds its cell grid to a CSS box, so the box's device pixels can differ slightly from the grid's. */
function isWithinDevicePixelRounding(
  size: PixelSize,
  cellGridSize: PixelSize,
  devicePixelRatio: number
): boolean {
  const tolerance = Math.max(1, Math.ceil(devicePixelRatio / 2))
  return (
    Math.abs(size.width - cellGridSize.width) <= tolerance &&
    Math.abs(size.height - cellGridSize.height) <= tolerance
  )
}

export function repairPaneWebglCanvasDpr(
  pane: ManagedPane,
  mode: 'resize' | 'wake' = 'resize'
): PaneWebglCanvasDprRepairState {
  const renderer = getXtermRenderer(pane)
  const canvas = renderer?._canvas ?? renderer?._gl?.canvas
  if (!renderer || !canvas) {
    return 'current'
  }
  if (isWebglCanvasBackingReleased(canvas)) {
    return 'released'
  }
  if (!canvas.isConnected) {
    return 'deferred'
  }
  const view = canvas.ownerDocument?.defaultView
  const expected = renderer.dimensions?.device?.canvas
  const expectedWidth = expected?.width ?? 0
  const expectedHeight = expected?.height ?? 0
  if (!view || expectedWidth <= 0 || expectedHeight <= 0) {
    return 'deferred'
  }
  const staleBackingWidth = canvas.width
  const cachedDevicePixelRatio = renderer._devicePixelRatio
  const devicePixelRatioChanged =
    typeof cachedDevicePixelRatio === 'number' && cachedDevicePixelRatio !== view.devicePixelRatio
  if (
    !devicePixelRatioChanged &&
    isWithinDevicePixelRounding(
      canvas,
      { width: expectedWidth, height: expectedHeight },
      view.devicePixelRatio
    )
  ) {
    return 'current'
  }
  try {
    // Refresh cached DPR/dimensions before resize rebuilds backing and layer sizes.
    renderer.handleDevicePixelRatioChange?.()
    renderer.handleResize?.(pane.terminal.cols, pane.terminal.rows)
    if (mode === 'wake') {
      // The first DPR repair can precede the wake sweep that waits for DEC 2026 to close.
      presentPaneViewport(pane, true)
    } else if (!presentEmptiedCanvas(pane.terminal)) {
      pane.terminal.refresh(0, pane.terminal.rows - 1)
    }
  } catch {
    // Pane may be mid-teardown; the next reveal/fit retries the check.
    return 'deferred'
  }
  recordTerminalWebglDiagnostic('webgl-canvas-dpr-repair', {
    paneId: pane.id,
    staleBackingWidth,
    expectedBackingWidth: expectedWidth,
    ...(cachedDevicePixelRatio === undefined ? {} : { cachedDevicePixelRatio }),
    devicePixelRatio: view.devicePixelRatio
  })
  return 'repaired'
}

/** Reveal of a released canvas: reallocate and draw past xterm's still-paused renderer so the first painted frame has content. Reuses the cached layout and atlas unless the DPR changed while hidden. */
export function restoreReleasedPaneWebglCanvas(
  pane: ManagedPane,
  devicePixelSize: PixelSize | null
): void {
  const renderer = getXtermRenderer(pane)
  const canvas = renderer?._canvas ?? renderer?._gl?.canvas
  const view = canvas?.ownerDocument?.defaultView
  if (!renderer || !canvas || !view) {
    return
  }
  try {
    if (
      renderer._devicePixelRatio !== view.devicePixelRatio &&
      renderer.handleDevicePixelRatioChange
    ) {
      // A monitor move while hidden: recompute dimensions and rebuild at the new DPR.
      renderer.handleDevicePixelRatioChange()
    } else if (canvas.width === 0 && canvas.height === 0) {
      const cellGridSize = {
        width: renderer.dimensions?.device?.canvas?.width ?? 0,
        height: renderer.dimensions?.device?.canvas?.height ?? 0
      }
      // xterm's device-pixel observer corrects a changed box, but never re-fires for an unchanged one.
      const size =
        devicePixelSize &&
        isWithinDevicePixelRounding(devicePixelSize, cellGridSize, view.devicePixelRatio)
          ? devicePixelSize
          : cellGridSize
      canvas.width = size.width
      canvas.height = size.height
    }
    presentPaneViewport(pane, true)
  } catch {
    // Pane may be mid-teardown; xterm's own observers still repaint a frame later.
  }
}
