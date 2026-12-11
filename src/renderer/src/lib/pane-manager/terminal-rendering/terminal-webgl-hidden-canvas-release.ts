import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '../../window-activity/window-park-visibility'

// Why: reallocating the backing on reveal costs ~0.2ms (one synchronous ResizeObserver frame), so 10s frees hidden GPU surfaces promptly without affecting rapid switching.
export const HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS = 10_000
// Wait longer when the entire window is hidden/occluded so quick alt-tabs never touch visible canvases.
export const WINDOW_HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS = 30_000

type CanvasRelease = {
  view: Window & typeof globalThis
  resize: ResizeObserver
  mutation: MutationObserver
  unsubscribeWindowVisibility: () => void
  timer: number | null
  // A zero-size element yields no initial ResizeObserver entry, so "no box" is the default until one reports.
  hasBox: boolean
  released: boolean
  lastDevicePixelSize: { width: number; height: number } | null
}

const releasesByCanvas = new WeakMap<HTMLCanvasElement, CanvasRelease>()
const ONE_PIXEL_RGBA = new Uint8Array([0, 0, 0, 0])

type AtlasTextureEntry = { texture?: WebGLTexture | null; version?: number }
type AtlasGlyphRenderer = { _atlasTextures?: AtlasTextureEntry[] }
type XtermWebglRendererForAtlasShrink = {
  _gl?: WebGL2RenderingContext
  _glyphRenderer?: AtlasGlyphRenderer & { value?: AtlasGlyphRenderer }
}

function getWebglRendererForAtlasShrink(
  webglAddon: unknown
): XtermWebglRendererForAtlasShrink | undefined {
  if (typeof webglAddon !== 'object' || webglAddon === null || !('_renderer' in webglAddon)) {
    return undefined
  }
  const renderer = webglAddon._renderer
  return typeof renderer === 'object' && renderer !== null
    ? (renderer satisfies XtermWebglRendererForAtlasShrink)
    : undefined
}

/** Shrink a hidden context's uploaded glyph atlas textures to 1x1 so xterm re-uploads from the shared CPU atlas on reveal. */
export function shrinkHiddenWebglAtlasTextures(webglAddon: unknown): void {
  const renderer = getWebglRendererForAtlasShrink(webglAddon)
  const gl = renderer?._gl
  if (!gl || gl.isContextLost?.()) {
    return
  }
  const glyphRenderer = renderer._glyphRenderer?.value ?? renderer._glyphRenderer
  const textures = glyphRenderer?._atlasTextures
  if (!Array.isArray(textures) || textures.length === 0) {
    return
  }
  let shrunk = false
  for (let i = 0; i < textures.length; i++) {
    const entry = textures[i]
    if (!entry?.texture || entry.version === -1) {
      continue
    }
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, entry.texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ONE_PIXEL_RGBA)
    entry.version = -1
    shrunk = true
  }
  if (shrunk) {
    gl.flush()
  }
}

/**
 * Chromium keeps a display:none WebGL canvas's drawing buffers (on macOS a back buffer plus up to
 * four pooled full-size surfaces), so collapse the backing store once the canvas has stayed without
 * a box. The reveal's ResizeObserver callback runs before that frame paints, and `restore` must
 * reallocate and draw synchronously there: xterm's renderer stays paused until its
 * IntersectionObserver task lands a frame later, and not every engine re-sizes the canvas itself.
 * `canRelease` vetoes panes whose reveal must stay allocation-free.
 */
export function releaseWebglCanvasBackingWhileHidden(
  canvas: HTMLCanvasElement,
  canRelease: () => boolean,
  restore: (devicePixelSize: { width: number; height: number } | null) => void,
  onRelease?: () => void
): void {
  const view = canvas.ownerDocument.defaultView
  if (!view?.ResizeObserver || !view.MutationObserver || releasesByCanvas.has(canvas)) {
    return
  }
  const cancelRelease = (): void => {
    if (release.timer !== null) {
      view.clearTimeout(release.timer)
      release.timer = null
    }
  }
  const isEffectivelyHidden = (): boolean => !release.hasBox || !getWindowParkVisible()
  const scheduleRelease = (): void => {
    if (
      release.timer !== null ||
      !isEffectivelyHidden() ||
      (canvas.width === 0 && canvas.height === 0)
    ) {
      return
    }
    const delayMs = release.hasBox
      ? WINDOW_HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS
      : HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS
    release.timer = view.setTimeout(() => {
      release.timer = null
      if (!isEffectivelyHidden()) {
        return
      }
      if (!canRelease()) {
        scheduleRelease()
        return
      }
      release.released = true
      canvas.width = 0
      canvas.height = 0
      try {
        onRelease?.()
      } catch {
        // Best-effort GPU texture release; xterm restores on reveal regardless.
      }
    }, delayMs)
  }
  const restoreIfReleased = (): void => {
    cancelRelease()
    if (release.released && release.hasBox && getWindowParkVisible()) {
      release.released = false
      restore(release.lastDevicePixelSize)
    }
  }
  const release: CanvasRelease = {
    view,
    resize: new view.ResizeObserver((entries) => {
      const entry = entries.at(-1)
      const box = entry?.contentRect
      release.hasBox = Boolean(box && (box.width > 0 || box.height > 0))
      const devicePixels = entry?.devicePixelContentBoxSize?.[0]
      if (devicePixels) {
        release.lastDevicePixelSize = {
          width: devicePixels.inlineSize,
          height: devicePixels.blockSize
        }
      }
      if (isEffectivelyHidden()) {
        scheduleRelease()
        return
      }
      restoreIfReleased()
    }),
    // Why: a resize while hidden regrows the backing without a box change, so no resize entry follows.
    mutation: new view.MutationObserver(() => scheduleRelease()),
    unsubscribeWindowVisibility: () => {},
    timer: null,
    hasBox: false,
    released: false,
    lastDevicePixelSize: null
  }
  release.unsubscribeWindowVisibility = subscribeWindowParkVisibility(() => {
    if (isEffectivelyHidden()) {
      scheduleRelease()
    } else {
      restoreIfReleased()
    }
  })
  release.resize.observe(canvas)
  release.mutation.observe(canvas, { attributeFilter: ['width', 'height'] })
  releasesByCanvas.set(canvas, release)
  // Attached while hidden: a boxless canvas gets no initial resize entry; one with a box cancels this.
  scheduleRelease()
}

export function stopReleasingWebglCanvasBacking(canvas: HTMLCanvasElement): void {
  const release = releasesByCanvas.get(canvas)
  if (!release) {
    return
  }
  if (release.timer !== null) {
    release.view.clearTimeout(release.timer)
  }
  release.resize.disconnect()
  release.mutation.disconnect()
  release.unsubscribeWindowVisibility()
  releasesByCanvas.delete(canvas)
}

export function isWebglCanvasBackingReleased(canvas: HTMLCanvasElement): boolean {
  return releasesByCanvas.get(canvas)?.released === true
}
