import type { NodeViewRenderer } from '@tiptap/core'

type PendingFormula = { dom: HTMLElement; draw: () => void }
type MathDrawing = {
  /** Formulas seen in this mount, drawn or not. */
  count: number
  /** In document order, so nothing above a drawn formula moves later. */
  pending: Set<PendingFormula>
  stop: () => void
}

const DRAWN_ON_OPEN = 200
const DRAWN_PER_FRAME = 25
const drawings = new WeakMap<Element, MathDrawing>()

function startMathDrawing(root: Element, pane: Element): MathDrawing {
  const finish = (): void => finishMathDrawing(root)
  // A key or click may jump, select or measure anywhere in the document.
  pane.addEventListener('keydown', finish, true)
  pane.addEventListener('pointerdown', finish, true)
  const drawFrame = (): void => {
    drawNext(drawing, DRAWN_PER_FRAME)
    if (drawing.pending.size === 0) {
      drawing.stop()
    } else {
      frame = requestAnimationFrame(drawFrame)
    }
  }
  let frame = requestAnimationFrame(drawFrame)
  const drawing: MathDrawing = {
    count: 0,
    pending: new Set(),
    stop: () => {
      cancelAnimationFrame(frame)
      pane.removeEventListener('keydown', finish, true)
      pane.removeEventListener('pointerdown', finish, true)
      drawings.delete(root)
    }
  }
  drawings.set(root, drawing)
  return drawing
}

function drawNext({ pending }: MathDrawing, count: number): void {
  for (const formula of pending) {
    if (count-- <= 0) {
      return
    }
    pending.delete(formula)
    formula.draw()
  }
}

/** Draws the formulas of a file that is opening in small pieces, so thousands do not block the window. */
export function drawMathInPieces(createView: NodeViewRenderer): NodeViewRenderer {
  return (props) => {
    const root = props.view.dom
    const opening =
      !('isEditorContentInitialized' in props.editor) || !props.editor.isEditorContentInitialized
    const pane = opening ? root.closest('.rich-markdown-editor-layout') : null
    if (!pane) {
      return createView(props)
    }
    const drawing = drawings.get(root) ?? startMathDrawing(root, pane)
    if (++drawing.count <= DRAWN_ON_OPEN) {
      return createView(props)
    }
    const dom = document.createElement(props.node.isInline ? 'span' : 'div')
    dom.textContent = props.node.attrs.latex
    const formula: PendingFormula = {
      dom,
      draw: () => {
        const drawn = createView(props).dom
        if (drawn instanceof HTMLElement) {
          // Highlights added while the formula was waiting are classes on `dom`.
          drawn.classList.add(...dom.classList)
          for (const { name, value } of drawn.attributes) {
            dom.setAttribute(name, value)
          }
          dom.replaceChildren(...drawn.childNodes)
        }
      }
    }
    drawing.pending.add(formula)
    return { dom, destroy: () => drawing.pending.delete(formula) }
  }
}

/** Draws every formula above `bottom`, an offset in the scrolled content, so that part has its final layout. */
export function drawMathAbove(root: Element, container: HTMLElement, bottom: number): void {
  const drawing = drawings.get(root)
  if (!drawing || container.clientHeight === 0) {
    return
  }
  // Drawn formulas can be shorter than their source, which brings more of them above `bottom`.
  while (drawing.pending.size > 0) {
    const limit = container.getBoundingClientRect().top - container.scrollTop + bottom
    let above = 0
    for (const { dom } of drawing.pending) {
      if (dom.getBoundingClientRect().top >= limit) {
        break
      }
      above++
    }
    if (above === 0) {
      return
    }
    drawNext(drawing, above)
  }
}

export function finishMathDrawing(root: Element): void {
  const drawing = drawings.get(root)
  if (drawing) {
    drawNext(drawing, Infinity)
    drawing.stop()
  }
}
