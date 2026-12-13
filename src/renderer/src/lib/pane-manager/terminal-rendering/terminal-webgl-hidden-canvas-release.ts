// Why: reallocating the backing on reveal costs about one frame, so only terminals left hidden this long pay it.
export const HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS = 30_000
// Rapid chat <-> terminal toggles within 5s stay zero-allocation; longer chat sessions free the occluded GPU surfaces.
export const CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS = 5_000

type CanvasRelease = {
  terminalKey?: object
  view: Window & typeof globalThis
  resize: ResizeObserver
  mutation: MutationObserver
  timer: number | null
  unsubscribeReleasable: (() => void) | null
  // A zero-size element yields no initial ResizeObserver entry, so "no box" is the default until one reports.
  hasBox: boolean
  occluded: boolean
  released: boolean
  lastDevicePixelSize: { width: number; height: number } | null
  scheduleRelease: () => void
  restoreIfReleased: () => void
}

const releasesByCanvas = new WeakMap<HTMLCanvasElement, CanvasRelease>()
const canvasByTerminal = new WeakMap<object, HTMLCanvasElement>()
const occludedTerminals = new WeakSet<object>()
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
  onRelease?: () => void,
  terminalKey?: object,
  subscribeReleasable?: (onReleasable: () => void) => (() => void) | null
): void {
  const view = canvas.ownerDocument.defaultView
  if (!view?.ResizeObserver || !view.MutationObserver || releasesByCanvas.has(canvas)) {
    return
  }
  if (terminalKey) {
    canvasByTerminal.set(terminalKey, canvas)
  }
  const initiallyOccluded = terminalKey ? occludedTerminals.has(terminalKey) : false
  const isEffectivelyHidden = (): boolean => !release.hasBox || release.occluded
  const clearReleasableSubscription = (): void => {
    release.unsubscribeReleasable?.()
    release.unsubscribeReleasable = null
  }
  const cancelRelease = (): void => {
    clearReleasableSubscription()
    if (release.timer !== null) {
      view.clearTimeout(release.timer)
      release.timer = null
    }
  }
  const scheduleRelease = (): void => {
    if (
      release.timer !== null ||
      !isEffectivelyHidden() ||
      (canvas.width === 0 && canvas.height === 0)
    ) {
      return
    }
    const delayMs = release.occluded
      ? CHAT_COVER_WEBGL_CANVAS_RELEASE_DELAY_MS
      : HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS
    release.timer = view.setTimeout(() => {
      release.timer = null
      if (!isEffectivelyHidden()) {
        return
      }
      if (!canRelease()) {
        if (subscribeReleasable) {
          clearReleasableSubscription()
          release.unsubscribeReleasable = subscribeReleasable(() => {
            clearReleasableSubscription()
            scheduleRelease()
          })
          return
        }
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
    if (release.released && release.hasBox && !release.occluded) {
      release.released = false
      restore(release.lastDevicePixelSize)
    }
  }
  const release: CanvasRelease = {
    terminalKey,
    view,
    resize: new view.ResizeObserver((entries) => {
      const entry = entries.at(-1)
      const box = entry?.contentRect
      release.hasBox = Boolean(box && (box.width > 0 || box.height > 0))
      const devicePixels = entry?.devicePixelContentBoxSize?.[0]
      if (
        release.hasBox &&
        devicePixels &&
        devicePixels.inlineSize > 0 &&
        devicePixels.blockSize > 0
      ) {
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
    timer: null,
    unsubscribeReleasable: null,
    hasBox: false,
    occluded: initiallyOccluded,
    released: false,
    lastDevicePixelSize: null,
    scheduleRelease,
    restoreIfReleased
  }
  release.resize.observe(canvas)
  release.mutation.observe(canvas, { attributeFilter: ['width', 'height'] })
  releasesByCanvas.set(canvas, release)
  // Attached while hidden: a boxless canvas gets no initial resize entry; one with a box cancels this.
  scheduleRelease()
}

export function setWebglCanvasOccluded(canvas: HTMLCanvasElement, occluded: boolean): void {
  const release = releasesByCanvas.get(canvas)
  if (!release || release.occluded === occluded) {
    return
  }
  release.occluded = occluded
  if (occluded) {
    release.scheduleRelease()
  } else {
    release.restoreIfReleased()
  }
}

/** Marks a terminal's WebGL canvas occluded by an opaque Native Chat cover so its GPU backing/atlas release without destroying the context. */
export function setWebglChatCoverOccluded(terminal: object, occluded: boolean): void {
  if (occluded) {
    occludedTerminals.add(terminal)
  } else {
    occludedTerminals.delete(terminal)
  }
  const canvas = canvasByTerminal.get(terminal)
  if (canvas) {
    setWebglCanvasOccluded(canvas, occluded)
  }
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
  release.resize.disconnect()
  release.mutation.disconnect()
  if (release.terminalKey && canvasByTerminal.get(release.terminalKey) === canvas) {
    canvasByTerminal.delete(release.terminalKey)
  }
  releasesByCanvas.delete(canvas)
}

export function isWebglCanvasBackingReleased(canvas: HTMLCanvasElement): boolean {
  return releasesByCanvas.get(canvas)?.released === true
}
