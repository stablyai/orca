import type { CellSize } from './terminal-math-overlay-layout'
import type {
  InlineMathPlacement,
  InlineMathPart,
  InlineTextStyle
} from './terminal-math-reflow-runs'
import { canCompactSingleRowDelimiters, measureSingleRowMath } from './terminal-math-row-fit'
import type { renderTerminalMath } from './terminal-math-typeset'

type InlineEquation = {
  element: HTMLSpanElement
  math: HTMLSpanElement
  part: InlineMathPart
}
export type PendingInlinePaint = {
  key: string
  node: HTMLDivElement
  content: HTMLDivElement
  equations: InlineEquation[]
  width: number
  height: number
  wrap: boolean
}

function applyTextStyle(element: HTMLElement, style: InlineTextStyle | undefined): void {
  if (!style) {
    return
  }
  element.style.color = style.foreground ?? ''
  element.style.backgroundColor = style.background ?? ''
  if (style.bold) {
    element.style.fontWeight = 'var(--pane-math-prose-bold)'
  }
  if (style.italic) {
    element.style.fontStyle = 'italic'
  }
  if (style.underline || style.strike) {
    element.style.textDecorationLine = [
      style.underline ? 'underline' : '',
      style.strike ? 'line-through' : ''
    ]
      .join(' ')
      .trim()
  }
  if (style.invisible) {
    element.style.visibility = 'hidden'
  }
}

export function createInlinePaint(
  doc: Document,
  key: string,
  placement: InlineMathPlacement,
  cell: CellSize,
  render: typeof renderTerminalMath
): PendingInlinePaint | undefined {
  const { box, parts } = placement
  const node = doc.createElement('div')
  node.className = 'pane-math-formula pane-math-reflow'
  node.setAttribute('data-inline', '')
  const bounds = doc.createElement('div')
  bounds.className = 'pane-math-box pane-math-reflow-box'
  const width = (box.right - box.left) * cell.width
  const height = (box.bottom - box.top) * cell.height
  Object.assign(bounds.style, {
    left: `${box.left * cell.width}px`,
    top: `${box.top * cell.height}px`,
    width: `${width}px`,
    height: `${height}px`
  })
  const content = doc.createElement('div')
  content.className = 'pane-math-reflow-content'
  const wrap = box.bottom - box.top > 1
  content.toggleAttribute('data-wrap', wrap)
  const equations: InlineEquation[] = []
  for (const part of parts) {
    const html = part.tex && render(part.tex, false)
    if (!html && !part.style) {
      content.append(doc.createTextNode(part.text))
      continue
    }
    const element = doc.createElement('span')
    applyTextStyle(element, part.style)
    if (html) {
      element.className = 'pane-math-flow-equation'
      const math = doc.createElement('span')
      math.className = 'pane-math-flow-tex'
      math.innerHTML = html
      element.append(math)
      equations.push({ element, math, part })
    } else {
      element.textContent = part.text
    }
    content.append(element)
  }
  if (!equations.length) {
    return
  }
  bounds.append(content)
  node.append(bounds)
  return { key, node, content, equations, width, height, wrap }
}

export function fitInlinePaints(
  paints: PendingInlinePaint[],
  cell: CellSize,
  render: typeof renderTerminalMath
): PendingInlinePaint[] {
  const fits = paints.map(({ content, equations }) => ({
    content: content.getBoundingClientRect(),
    equations: equations.map(({ math }) => measureSingleRowMath(math, Infinity, cell.height, true))
  }))
  const retries: (() => void)[] = []
  paints.forEach(({ equations }, i) => {
    equations.forEach(({ math, part }, j) => {
      if (!fits[i].equations[j].retryDelimiters) {
        return
      }
      const tex = part.tex!
      const html = canCompactSingleRowDelimiters(tex) && render(tex, false, true)
      if (html) {
        math.innerHTML = html
        retries.push(() => {
          fits[i].equations[j] = measureSingleRowMath(math, Infinity, cell.height, true)
        })
      }
    })
  })
  retries.forEach((measure) => measure())
  const rejected: PendingInlinePaint[] = []
  const remeasure: PendingInlinePaint[] = []
  paints.forEach((paint, i) => {
    const measured = fits[i]
    let width = measured.content.width
    let formatted = 0
    let changedToRaw = false
    paint.equations.forEach(({ element, math, part }, j) => {
      const { width: mathWidth, scale, fits: fitsRow } = measured.equations[j]
      if (!fitsRow) {
        element.className = ''
        element.textContent = part.text
        changedToRaw = true
      } else {
        width += mathWidth * scale
        element.style.width = `${mathWidth * scale}px`
        math.style.setProperty('--pane-math-scale', String(scale))
        formatted++
      }
    })
    if (formatted === 0) {
      rejected.push(paint)
    } else if (paint.wrap || changedToRaw) {
      remeasure.push(paint)
    } else if (width > paint.width + 1 || measured.content.height > paint.height + 0.5) {
      rejected.push(paint)
    }
  })
  // The first layout measures prose with zero-width equation slots.
  for (const paint of remeasure) {
    const size = paint.content.getBoundingClientRect()
    if (
      Math.max(size.width, paint.content.scrollWidth) > paint.width + 1 ||
      size.height > paint.height + 0.5
    ) {
      rejected.push(paint)
    }
  }
  return rejected
}
