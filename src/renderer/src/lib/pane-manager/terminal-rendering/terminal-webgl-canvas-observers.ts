export type CanvasGeometryTarget = {
  hasBox: boolean
  boxHiddenDeadline: number | null
  lastDevicePixelSize: { width: number; height: number } | null
  syncHiddenState: () => void
}

/** Observes box visibility and hidden-time backing regrowth so hidden WebGL canvases collapse and restore cleanly. */
export function observeWebglCanvasGeometry(
  view: Window & typeof globalThis,
  canvas: HTMLCanvasElement,
  target: CanvasGeometryTarget,
  hiddenReleaseDelayMs: number
): () => void {
  const resize = new view.ResizeObserver((entries) => {
    const entry = entries.at(-1)
    const box = entry?.contentRect
    const nextHasBox = Boolean(box && (box.width > 0 || box.height > 0))
    if (nextHasBox !== target.hasBox) {
      target.hasBox = nextHasBox
      target.boxHiddenDeadline = nextHasBox ? null : Date.now() + hiddenReleaseDelayMs
    }
    const devicePixels = entry?.devicePixelContentBoxSize?.[0]
    if (devicePixels && (devicePixels.inlineSize > 0 || devicePixels.blockSize > 0)) {
      target.lastDevicePixelSize = {
        width: devicePixels.inlineSize,
        height: devicePixels.blockSize
      }
    }
    target.syncHiddenState()
  })
  // Why: a resize while hidden regrows the backing without a box change, so no resize entry follows.
  const mutation = new view.MutationObserver(() => {
    if (canvas.width > 0 && canvas.height > 0) {
      target.lastDevicePixelSize = { width: canvas.width, height: canvas.height }
      // Heavy resume fit can resize and paint before ResizeObserver reports the restored box; avoid collapsing a live reveal frame.
      if (!target.hasBox && canvas.isConnected && canvas.getClientRects?.().length > 0) {
        target.hasBox = true
        target.boxHiddenDeadline = null
      }
    }
    target.syncHiddenState()
  })
  resize.observe(canvas)
  mutation.observe(canvas, { attributeFilter: ['width', 'height'] })
  return () => {
    resize.disconnect()
    mutation.disconnect()
  }
}
