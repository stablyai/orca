const ONE_PIXEL_RGBA = new Uint8Array([0, 0, 0, 0])

type AtlasTextureEntry = { texture?: WebGLTexture | null; version?: number }
type AtlasGlyphRenderer = {
  _atlasTextures?: AtlasTextureEntry[]
  _uploadedTextureCount?: number
}
type XtermWebglRendererForAtlasShrink = {
  _gl?: WebGL2RenderingContext
  _canvas?: HTMLCanvasElement
  _glyphRenderer?: AtlasGlyphRenderer & { value?: AtlasGlyphRenderer }
  renderRows?: (start: number, end: number) => void
}

const suppressedRenderRows = new WeakMap<
  XtermWebglRendererForAtlasShrink,
  { original: (start: number, end: number) => void; hadOwn: boolean }
>()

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

/** Suppress WebGL draw/atlas-upload calls while the canvas or its atlas is released; PTY parsing continues normally. */
export function suppressWebglRendererWhileReleased(webglAddon: unknown): void {
  const renderer = getWebglRendererForAtlasShrink(webglAddon)
  if (
    !renderer ||
    typeof renderer.renderRows !== 'function' ||
    suppressedRenderRows.has(renderer)
  ) {
    return
  }
  suppressedRenderRows.set(renderer, {
    original: renderer.renderRows,
    hadOwn: Object.hasOwn(renderer, 'renderRows')
  })
  renderer.renderRows = () => {}
}

/** Restore WebGL draw calls before synchronous reveal presentation runs. */
export function restoreWebglRendererAfterRelease(webglAddon: unknown): void {
  const renderer = getWebglRendererForAtlasShrink(webglAddon)
  if (!renderer) {
    return
  }
  const saved = suppressedRenderRows.get(renderer)
  if (!saved) {
    return
  }
  suppressedRenderRows.delete(renderer)
  if (saved.hadOwn) {
    renderer.renderRows = saved.original
  } else {
    delete renderer.renderRows
  }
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
  const uploadedCount = glyphRenderer?._uploadedTextureCount
  // Bound the shrink loop by the renderer's high-water uploaded slot count; slots at or above it remain at xterm's initial 1x1 allocation.
  const limit =
    typeof uploadedCount === 'number'
      ? Math.min(textures.length, Math.max(0, uploadedCount))
      : textures.length
  let shrunk = false
  for (let i = 0; i < limit; i++) {
    const entry = textures[i]
    // Always shrink valid handles: GlyphRenderer.setAtlas() sets version = -1 without releasing GPU storage.
    if (!entry?.texture) {
      continue
    }
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, entry.texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ONE_PIXEL_RGBA)
    entry.version = -1
    shrunk = true
  }
  if (typeof uploadedCount === 'number' && glyphRenderer) {
    glyphRenderer._uploadedTextureCount = 0
  }
  if (shrunk) {
    gl.flush()
  }
}

/** Suppress WebGL draws and shrink uploaded glyph atlas textures without touching the canvas pixels. */
export function releaseHiddenWebglResources(webglAddon: unknown): void {
  suppressWebglRendererWhileReleased(webglAddon)
  shrinkHiddenWebglAtlasTextures(webglAddon)
}

export function getXtermWebglCanvas(webglAddon: unknown): HTMLCanvasElement | undefined {
  const canvas = getWebglRendererForAtlasShrink(webglAddon)?._canvas
  return typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement
    ? canvas
    : undefined
}

export function releaseXtermWebglContext(
  webglAddon: unknown,
  stopCanvasRelease: (canvas: HTMLCanvasElement) => void
): void {
  try {
    // Windows/ANGLE may retain driver contexts after canvas removal; explicitly lose them to avoid Chromium’s active-context budget on rapid activation (#6874).
    const renderer = getWebglRendererForAtlasShrink(webglAddon)
    if (renderer?._canvas) {
      stopCanvasRelease(renderer._canvas)
    }
    // WebglRenderer.dispose() calls WEBGL_lose_context.loseContext(); zero canvas dimensions here to release backing memory promptly.
    if (renderer?._canvas) {
      renderer._canvas.width = 0
      renderer._canvas.height = 0
    }
  } catch {}
}

export function createHiddenWebglReleaseHooks(webglAddon: unknown): {
  onSyncHold: () => void
  onRelease: () => void
  onBeforeRestore: () => void
  getWebglContext: () => WebGL2RenderingContext | undefined
} {
  const release = (): void => releaseHiddenWebglResources(webglAddon)
  return {
    onSyncHold: release,
    onRelease: release,
    onBeforeRestore: () => restoreWebglRendererAfterRelease(webglAddon),
    getWebglContext: () => getWebglRendererForAtlasShrink(webglAddon)?._gl
  }
}
