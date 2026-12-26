import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { MarkupDrawingSize } from '../capture/useMarkupMode'
import { blitMarkupScene, renderCommittedLayer } from './markup-canvas-render'
import { useMarkupKeyboardShortcuts, type PendingText } from './useMarkupKeyboardShortcuts'
import { useMarkupPointerHandlers } from './useMarkupPointerHandlers'
import {
  applyDocumentCommand,
  canUndoMarkup,
  redoMarkup,
  undoMarkup,
  type MarkupEditorState
} from './markup-gesture'
import type { TextInkBoxMeasurer } from './markup-shape-hit-test'
import { textInkBox } from './markup-shape-render'
import {
  canRedo,
  clearShapes,
  commitShape,
  createMarkupDocument,
  DEFAULT_MARKUP_COLOR,
  DEFAULT_MARKUP_FONT_SIZE,
  DEFAULT_MARKUP_WIDTH,
  setShapes,
  type MarkupShape,
  type MarkupTool
} from './markup-drawing-model'

type Size = { width: number; height: number; dpr: number }

// Own document, tool, pending text and paint state; committed shapes support erasure without re-editing.
export function useMarkupEditor(
  capture: MarkupDrawingSize,
  busy: boolean,
  onCancel: () => void,
  /** Strokes of a reopened drawing (Undo after a discard). */
  initialShapes?: readonly MarkupShape[],
  /** The page this drawing belongs to; Undo/Redo and Esc act only for keys that resolve to it. */
  ownerPageId?: string
) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textInputRef = useRef<HTMLInputElement | null>(null)
  // Cache committed raster ink so pointer moves do not re-stroke the document.
  const committedLayerRef = useRef<HTMLCanvasElement | null>(null)
  if (committedLayerRef.current === null) {
    committedLayerRef.current = document.createElement('canvas')
  }

  const [size, setSize] = useState<Size>({ width: 0, height: 0, dpr: 1 })
  const [{ doc, gesture }, setState] = useState<MarkupEditorState>(() => ({
    // As one undoable step, so Undo and Clear work on a reopened drawing.
    doc: initialShapes?.length
      ? setShapes(createMarkupDocument(), [...initialShapes])
      : createMarkupDocument(),
    gesture: null
  }))
  const drawing = gesture?.kind === 'draw' ? gesture.shape : null
  const erasedIds = gesture?.kind === 'erase' ? gesture.erasedIds : null
  // Share visible ink with export so in-flight erasures cannot reappear in the copied PNG.
  const shapes = useMemo(
    () =>
      erasedIds && erasedIds.size > 0
        ? doc.shapes.filter((shape) => !erasedIds.has(shape.id))
        : doc.shapes,
    [doc.shapes, erasedIds]
  )
  const [tool, setTool] = useState<MarkupTool>('pen')
  const [color, setColor] = useState<string>(DEFAULT_MARKUP_COLOR)
  const [width, setWidth] = useState<number>(DEFAULT_MARKUP_WIDTH)
  const [fontSize, setFontSize] = useState<number>(DEFAULT_MARKUP_FONT_SIZE)
  const [pendingText, setPendingText] = useState<PendingText | null>(null)

  // Track the content-box size so the canvas matches the frozen backdrop exactly.
  useEffect(() => {
    const root = rootRef.current
    if (!root) {
      return undefined
    }
    const canvas = canvasRef.current
    const layer = committedLayerRef.current
    const measure = () => {
      const rect = root.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      // Ignore identical measurements to avoid redundant paints.
      setSize((prev) =>
        prev.width === rect.width && prev.height === rect.height && prev.dpr === dpr
          ? prev
          : { width: rect.width, height: rect.height, dpr }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    // Monitor DPR changes need window resize measurement; ResizeObserver sees only CSS size changes.
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      if (layer) {
        layer.width = 0
        layer.height = 0
      }
      if (canvas) {
        canvas.width = 0
        canvas.height = 0
      }
    }
  }, [])

  const { cssWidth, cssHeight } = capture
  const { dpr } = size
  const scaleX = size.width / cssWidth
  const scaleY = size.height / cssHeight

  // Re-rasterize only for ink/size changes, independent of in-progress pointer moves.
  useEffect(() => {
    const layer = committedLayerRef.current
    if (!layer) {
      return
    }
    renderCommittedLayer(layer, shapes, cssWidth, cssHeight, dpr)
  }, [shapes, cssWidth, cssHeight, dpr])

  // Coalesce pointermove bursts into one cached blit per frame.
  useEffect(() => {
    const canvas = canvasRef.current
    const layer = committedLayerRef.current
    if (!canvas || !layer) {
      return undefined
    }
    const handle = requestAnimationFrame(() => {
      // Skip copying an empty surface on every move of the first stroke.
      const background = drawing && shapes.length === 0 ? null : layer
      blitMarkupScene(canvas, background, drawing, cssWidth, cssHeight, dpr)
    })
    return () => cancelAnimationFrame(handle)
  }, [shapes, drawing, cssWidth, cssHeight, dpr])

  // Why: focus the text input on mount — a placement click can beat autoFocus.
  useEffect(() => {
    if (!pendingText) {
      return undefined
    }
    const handle = requestAnimationFrame(() => textInputRef.current?.focus())
    return () => cancelAnimationFrame(handle)
  }, [pendingText])

  const undo = useCallback(() => setState(undoMarkup), [])
  const redo = useCallback(() => setState(redoMarkup), [])
  const clear = useCallback(() => {
    // Drop pending text too; a later input blur must not restore it after Clear.
    setPendingText(null)
    setState((state) => applyDocumentCommand(state, clearShapes))
  }, [])

  const measureTextInkBox = useCallback<TextInkBoxMeasurer>((shape) => {
    const ctx = committedLayerRef.current?.getContext('2d')
    return ctx ? textInkBox(ctx, shape) : null
  }, [])

  useMarkupKeyboardShortcuts({ pendingText, setPendingText, undo, redo, onCancel, ownerPageId })

  const pointerHandlers = useMarkupPointerHandlers({
    capture,
    scaleX,
    scaleY,
    busy,
    tool,
    color,
    width,
    pendingText,
    canvasRef,
    measureTextInkBox,
    setPendingText,
    setState
  })

  const commitPendingText = useCallback(
    (text: string) => {
      const at = pendingText
      setPendingText(null)
      const trimmed = text.trim()
      if (!at || trimmed.length === 0) {
        return
      }
      setState((state) => ({
        ...state,
        doc: commitShape(state.doc, {
          id: createBrowserUuid(),
          kind: 'text',
          color,
          at,
          text: trimmed,
          fontSize
        })
      }))
    },
    [color, fontSize, pendingText]
  )

  const cancelPendingText = useCallback(() => setPendingText(null), [])

  return {
    scaleX,
    scaleY,
    rootRef,
    canvasRef,
    textInputRef,
    tool,
    color,
    width,
    fontSize,
    pendingText,
    shapes,
    canUndo: canUndoMarkup({ doc, gesture }),
    canRedo: canRedo(doc),
    setTool,
    setColor,
    setWidth,
    setFontSize,
    undo,
    redo,
    clear,
    ...pointerHandlers,
    commitPendingText,
    cancelPendingText
  }
}
