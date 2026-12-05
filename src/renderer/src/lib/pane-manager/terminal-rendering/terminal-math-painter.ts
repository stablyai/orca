import type { IBufferRange, ITerminalOptions } from '@xterm/xterm'
import {
  selectionIntersects,
  spanBox,
  type CellSize,
  type MathBox,
  type MathPlacement
} from './terminal-math-overlay-layout'
import {
  createInlinePaint,
  fitInlinePaints,
  type PendingInlinePaint
} from './terminal-math-reflow-paint'
import type { InlineMathPlacement } from './terminal-math-reflow-runs'
import { canCompactSingleRowDelimiters, measureSingleRowMath } from './terminal-math-row-fit'
import type { renderTerminalMath } from './terminal-math-typeset'

export type TerminalOverlayPlacement = MathPlacement | InlineMathPlacement
export type MathProseMetrics = Pick<
  ITerminalOptions,
  'fontSize' | 'fontFamily' | 'fontWeight' | 'fontWeightBold' | 'letterSpacing'
>
type PaintedMath = { element: HTMLDivElement; reflow?: MathBox }

type PendingMathPaint = {
  key: string
  placement: MathPlacement
  formula: HTMLDivElement
  content: HTMLDivElement
  mode: 'display' | 'compact-display' | 'inline'
  width: number
  height: number
}

function layoutBox(element: HTMLElement, box: MathBox, cell: CellSize): void {
  Object.assign(element.style, {
    left: `${box.left * cell.width}px`,
    top: `${box.top * cell.height}px`,
    width: `${(box.right - box.left) * cell.width}px`,
    height: `${(box.bottom - box.top) * cell.height}px`
  })
  if (box.right < box.contentEndCol) {
    element.style.setProperty(
      '--pane-math-available-right',
      `${(box.contentEndCol - box.right) * cell.width}px`
    )
  }
}

function createMathPaint(
  doc: Document,
  key: string,
  placement: MathPlacement,
  cell: CellSize,
  html: string
): PendingMathPaint {
  const { displayMode, leftAligned, spans, box, borrowed } = placement
  const mode = displayMode ? (box.bottom - box.top === 1 ? 'compact-display' : 'display') : 'inline'
  const formula = doc.createElement('div')
  formula.className = 'pane-math-formula'
  formula.toggleAttribute('data-inline', mode === 'inline')
  formula.toggleAttribute('data-compact-display', mode === 'compact-display')
  for (const span of spans) {
    const raw = spanBox(span)
    if (
      raw.left === raw.right ||
      (!borrowed &&
        raw.left >= box.left &&
        raw.right <= box.right &&
        (raw.right < box.right || raw.contentEndCol <= box.contentEndCol))
    ) {
      continue
    }
    const mask = doc.createElement('div')
    mask.className = 'pane-math-mask'
    layoutBox(mask, raw, cell)
    formula.append(mask)
  }
  const bounds = doc.createElement('div')
  bounds.className = 'pane-math-box'
  bounds.toggleAttribute('data-borrowed-rows', borrowed)
  layoutBox(bounds, box, cell)
  const content = doc.createElement('div')
  content.className = 'pane-math-content'
  content.toggleAttribute('data-left-aligned', leftAligned)
  content.innerHTML = html
  bounds.append(content)
  formula.append(bounds)
  return {
    key,
    placement,
    formula,
    content,
    mode,
    width: (box.right - box.left) * cell.width - (leftAligned ? 2 : 0),
    height: (box.bottom - box.top) * cell.height
  }
}

function measureMathPaints(paints: PendingMathPaint[]) {
  return paints.map((paint) => {
    const { content, mode, width, height, placement } = paint
    if (mode !== 'display') {
      return { paint, ...measureSingleRowMath(content, width, height, !placement.displayMode) }
    }
    const natural = content.getBoundingClientRect()
    const scale = Math.min(1, width / natural.width, height / natural.height)
    return { paint, scale, fits: scale >= 0.6, retryDelimiters: false }
  })
}

function applyFit({ paint, scale }: { paint: PendingMathPaint; scale: number }): void {
  paint.content.style.setProperty('--pane-math-scale', String(scale))
}

export function createTerminalMathPainter(layer: HTMLElement) {
  let nodes = new Map<string, PaintedMath | null>()
  let metricsSignature = ''

  function clear(): void {
    nodes.clear()
    layer.replaceChildren()
  }

  function paint(
    placements: TerminalOverlayPlacement[],
    viewportY: number,
    cell: CellSize,
    render: typeof renderTerminalMath,
    typography: MathProseMetrics
  ): void {
    const nextMetrics = JSON.stringify([cell.width, cell.height, typography])
    if (metricsSignature !== nextMetrics) {
      clear()
      metricsSignature = nextMetrics
      const { fontSize, fontFamily, fontWeight, fontWeightBold, letterSpacing } = typography
      layer.style.fontSize = fontSize ? `${fontSize}px` : ''
      layer.style.setProperty('--pane-math-prose-family', fontFamily ?? '')
      layer.style.setProperty('--pane-math-prose-weight', String(fontWeight ?? 'normal'))
      layer.style.setProperty('--pane-math-prose-bold', String(fontWeightBold ?? 'bold'))
      layer.style.setProperty('--pane-math-prose-spacing', `${letterSpacing ?? 0}px`)
      layer.style.setProperty('--pane-math-prose-line-height', `${cell.height}px`)
    }
    // Reuse overlapping formulas on scroll; translate their buffer coordinates into the viewport.
    layer.style.setProperty('--pane-math-viewport-offset', `${-viewportY * cell.height}px`)
    const next = new Map<string, PaintedMath | null>()
    const doc = layer.ownerDocument
    const fragment = doc.createDocumentFragment()
    const added: PendingMathPaint[] = []
    const flows: PendingInlinePaint[] = []
    for (const placement of placements) {
      const key = JSON.stringify(placement)
      const existing = nodes.get(key)
      if (existing !== undefined) {
        next.set(key, existing)
        continue
      }
      if ('parts' in placement) {
        const flow = createInlinePaint(doc, key, placement, cell, render)
        next.set(key, flow ? { element: flow.node, reflow: placement.box } : null)
        if (flow) {
          flows.push(flow)
          fragment.append(flow.node)
        }
        continue
      }
      const html = render(placement.tex, placement.displayMode)
      if (!html) {
        next.set(key, null)
        continue
      }
      const pending = createMathPaint(doc, key, placement, cell, html)
      next.set(key, { element: pending.formula })
      added.push(pending)
      fragment.append(pending.formula)
    }
    for (const [key, node] of nodes) {
      if (!next.has(key)) {
        node?.element.remove()
      }
    }
    nodes = next
    if (added.length === 0 && flows.length === 0) {
      return
    }
    layer.append(fragment)

    function discard({ formula, key }: PendingMathPaint): void {
      formula.remove()
      nodes.set(key, null)
    }

    const candidates = measureMathPaints(added)
    const textstyle: typeof candidates = []
    const remaining = candidates.filter((fit) => {
      const { paint, scale, fits } = fit
      const { placement, content, mode } = paint
      const inline =
        mode === 'compact-display' && (!fits || scale < 0.95) && render(placement.tex, false)
      if (inline) {
        paint.mode = 'inline'
        content.innerHTML = inline
        textstyle.push(fit)
      }
      return !inline
    })
    const alternate = measureMathPaints(textstyle.map(({ paint }) => paint)).map((fit, i) => {
      const original = textstyle[i]
      if (original.fits && (!fit.fits || original.scale >= fit.scale)) {
        const { paint } = original
        paint.mode = 'compact-display'
        paint.content.innerHTML = render(paint.placement.tex, true)!
        return original
      }
      return fit
    })
    const compact: PendingMathPaint[] = []
    for (const fit of [...remaining, ...alternate]) {
      if (fit.fits) {
        applyFit(fit)
        continue
      }
      const { paint, retryDelimiters } = fit
      const { tex } = paint.placement
      const html =
        paint.mode === 'inline' &&
        retryDelimiters &&
        canCompactSingleRowDelimiters(tex) &&
        render(tex, false, true)
      if (html) {
        paint.content.innerHTML = html
        compact.push(paint)
      } else {
        discard(paint)
      }
    }
    for (const fit of measureMathPaints(compact)) {
      if (fit.fits) {
        applyFit(fit)
      } else {
        discard(fit.paint)
      }
    }
    for (const { node, key } of fitInlinePaints(flows, cell, render)) {
      node.remove()
      nodes.set(key, null)
    }
  }

  function updateSelection(selection: IBufferRange | undefined, columnSelection: boolean): void {
    for (const node of nodes.values()) {
      if (node?.reflow) {
        node.element.hidden = Boolean(
          selection && selectionIntersects(selection, columnSelection, node.reflow)
        )
      }
    }
  }

  return {
    clear,
    paint,
    updateSelection,
    invalidateMetrics: () => {
      metricsSignature = ''
    }
  }
}
