import { getWindowHiddenDeadline, invokeBestEffort } from './terminal-webgl-window-hidden-deadline'
import type { CanvasReleaseRecord } from './terminal-webgl-canvas-observers'

const flushSinksByDocument = new WeakMap<Document, { element: HTMLDivElement; refCount: number }>()
const MAX_FRONT_BUFFER_FLUSH_REGROWTH_RETRIES = 1

const FRONT_BUFFER_FLUSH_SINK_CSS =
  'position:fixed;left:0;top:0;width:1px;height:1px;z-index:2147483647;pointer-events:none;overflow:hidden;'
const FRONT_BUFFER_FLUSH_CANVAS_CSS = 'position:absolute;left:0;top:0;width:1px;height:1px;'

function acquireFrontBufferFlushSink(doc: Document): HTMLDivElement | null {
  if (!doc.body) {
    return null
  }
  const existing = flushSinksByDocument.get(doc)
  if (existing) {
    existing.refCount += 1
    if (existing.element.parentNode !== doc.body) {
      doc.body.appendChild(existing.element)
    }
    return existing.element
  }
  const element = doc.createElement('div')
  element.style.cssText = FRONT_BUFFER_FLUSH_SINK_CSS
  doc.body.appendChild(element)
  flushSinksByDocument.set(doc, { element, refCount: 1 })
  return element
}

function releaseFrontBufferFlushSink(doc: Document): void {
  const existing = flushSinksByDocument.get(doc)
  if (!existing) {
    return
  }
  existing.refCount -= 1
  if (existing.refCount <= 0) {
    flushSinksByDocument.delete(doc)
    existing.element.remove()
  }
}

/**
 * Commit one transparent 1x1 WebGL frame over two animation frames so Chromium's DrawingBuffer
 * swaps and releases the full-size front_color_buffer_ IOSurface retained while display:none or occluded.
 */
export function startHiddenWebglFrontBufferFlush(
  canvas: HTMLCanvasElement,
  view: Window & typeof globalThis,
  gl: WebGL2RenderingContext | undefined,
  release: CanvasReleaseRecord
): void {
  if (
    release.frontBufferFlushed ||
    release.flushingFrontBuffer ||
    release.frontBufferFlushRegrowthRetries > MAX_FRONT_BUFFER_FLUSH_REGROWTH_RETRIES ||
    getWindowHiddenDeadline() !== null ||
    !gl ||
    gl.isContextLost?.() ||
    gl.getContextAttributes?.()?.alpha === false ||
    typeof view.requestAnimationFrame !== 'function' ||
    typeof view.cancelAnimationFrame !== 'function'
  ) {
    return
  }
  const doc = canvas.ownerDocument
  const parent = canvas.parentNode
  if (!parent || !doc?.body) {
    return
  }

  let savedViewport: Int32Array | null = null
  let savedClearColor: Float32Array | null = null
  let savedColorMask: boolean[] | null = null
  let savedScissor = false
  let savedRasterizerDiscard = false
  let savedDrawFbo: WebGLFramebuffer | null = null
  const hasDrawFbo =
    typeof gl.DRAW_FRAMEBUFFER_BINDING === 'number' &&
    typeof gl.DRAW_FRAMEBUFFER === 'number' &&
    typeof gl.bindFramebuffer === 'function'
  const hasRasterizerDiscard = typeof gl.RASTERIZER_DISCARD === 'number'
  try {
    const rawViewport: unknown = gl.getParameter(gl.VIEWPORT)
    savedViewport =
      rawViewport instanceof Int32Array && rawViewport.length >= 4 ? rawViewport : null
    const rawClearColor: unknown = gl.getParameter(gl.COLOR_CLEAR_VALUE)
    savedClearColor =
      rawClearColor instanceof Float32Array && rawClearColor.length >= 4 ? rawClearColor : null
    const rawColorMask: unknown = gl.getParameter(gl.COLOR_WRITEMASK)
    savedColorMask =
      Array.isArray(rawColorMask) &&
      rawColorMask.length >= 4 &&
      rawColorMask.every((v): v is boolean => typeof v === 'boolean')
        ? rawColorMask
        : null
    savedScissor = gl.isEnabled(gl.SCISSOR_TEST)
    if (hasRasterizerDiscard) {
      savedRasterizerDiscard = gl.isEnabled(gl.RASTERIZER_DISCARD)
    }
    if (hasDrawFbo) {
      savedDrawFbo = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) ?? null
    }
  } catch {
    return
  }

  const sink = acquireFrontBufferFlushSink(doc)
  if (!sink) {
    return
  }
  const nextSibling = canvas.nextSibling
  const savedCssText = canvas.style.cssText

  let rafId: number | null = null
  let finished = false

  const restoreGlState = (): void => {
    invokeBestEffort(() => {
      if (gl.isContextLost?.()) {
        return
      }
      if (hasDrawFbo && savedDrawFbo !== null) {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, savedDrawFbo)
      }
      if (savedViewport) {
        gl.viewport(savedViewport[0], savedViewport[1], savedViewport[2], savedViewport[3])
      }
      if (savedClearColor) {
        gl.clearColor(
          savedClearColor[0],
          savedClearColor[1],
          savedClearColor[2],
          savedClearColor[3]
        )
      }
      if (savedColorMask) {
        gl.colorMask(savedColorMask[0], savedColorMask[1], savedColorMask[2], savedColorMask[3])
      }
      if (savedScissor) {
        gl.enable(gl.SCISSOR_TEST)
      } else {
        gl.disable(gl.SCISSOR_TEST)
      }
      if (hasRasterizerDiscard) {
        if (savedRasterizerDiscard) {
          gl.enable(gl.RASTERIZER_DISCARD)
        } else {
          gl.disable(gl.RASTERIZER_DISCARD)
        }
      }
    })
  }

  const cleanup = (markFlushed: boolean): void => {
    if (finished) {
      return
    }
    finished = true
    if (rafId !== null) {
      const pending = rafId
      rafId = null
      invokeBestEffort(() => view.cancelAnimationFrame(pending))
    }
    release.cancelFrontBufferFlush = null
    // Check before zeroing: a mid-flush resize or display-scale change can grow the backing back to full size.
    const maxFlushBackingPx = Math.ceil(view.devicePixelRatio > 0 ? view.devicePixelRatio : 1) + 1
    const grewDuringFlush = canvas.width > maxFlushBackingPx || canvas.height > maxFlushBackingPx
    try {
      canvas.width = 0
      canvas.height = 0
      const currentWidth = canvas.style.width
      const currentHeight = canvas.style.height
      canvas.style.cssText = savedCssText
      if (currentWidth && currentWidth !== '1px') {
        canvas.style.width = currentWidth
      }
      if (currentHeight && currentHeight !== '1px') {
        canvas.style.height = currentHeight
      }
      parent.insertBefore(canvas, nextSibling?.parentNode === parent ? nextSibling : null)
    } finally {
      releaseFrontBufferFlushSink(doc)
      release.flushingFrontBuffer = false
      release.flushParent = null
    }
    if (markFlushed) {
      if (!grewDuringFlush) {
        release.frontBufferFlushed = true
      } else {
        release.frontBufferFlushRegrowthRetries += 1
        if (release.frontBufferFlushRegrowthRetries <= MAX_FRONT_BUFFER_FLUSH_REGROWTH_RETRIES) {
          release.syncHiddenState()
        }
      }
    }
  }

  release.flushingFrontBuffer = true
  release.flushParent = canvas.parentElement ?? null
  release.cancelFrontBufferFlush = () => cleanup(false)

  try {
    canvas.style.cssText = FRONT_BUFFER_FLUSH_CANVAS_CSS
    sink.appendChild(canvas)
    canvas.width = 1
    canvas.height = 1
    try {
      if (hasDrawFbo && savedDrawFbo !== null) {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
      }
      if (savedScissor) {
        gl.disable(gl.SCISSOR_TEST)
      }
      if (hasRasterizerDiscard && savedRasterizerDiscard) {
        gl.disable(gl.RASTERIZER_DISCARD)
      }
      gl.colorMask(true, true, true, true)
      gl.viewport(0, 0, 1, 1)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.flush()
    } finally {
      // Restore GL state synchronously so mid-flush handleResize() viewport updates are never overwritten later.
      restoreGlState()
    }

    // Frame 1 submits the 1x1 buffer to Viz; frame 2 lets Viz return the previous full-size front buffer.
    rafId = view.requestAnimationFrame(() => {
      try {
        rafId = view.requestAnimationFrame(() => {
          rafId = null
          cleanup(true)
        })
      } catch {
        rafId = null
        cleanup(false)
      }
    })
  } catch {
    cleanup(false)
  }
}
