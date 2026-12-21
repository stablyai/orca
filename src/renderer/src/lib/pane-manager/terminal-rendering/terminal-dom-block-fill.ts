const BLOCK_FG_VAR = '--orca-block-fg'
const FILL_ATTR = 'data-orca-block-fill'
// The span's inline color before the fill ('' when it had none), restored on clear.
const INLINE_FG_ATTR = 'data-orca-block-inline-fg'
const INLINE_DECORATION_FG_ATTR = 'data-orca-block-inline-decoration-fg'

function gradient(axis: 'bottom' | 'right', solidPercent: number, fromStart: boolean): string {
  const dir = axis === 'bottom' ? 'to bottom' : 'to right'
  const fg = `var(${BLOCK_FG_VAR})`
  if (fromStart) {
    return `linear-gradient(${dir}, ${fg} ${solidPercent}%, transparent ${solidPercent}%)`
  }
  const gap = 100 - solidPercent
  return `linear-gradient(${dir}, transparent ${gap}%, ${fg} ${gap}%)`
}

/** CSS background-image that fills the cell the way WebGL custom glyphs do. */
export function backgroundImageForUniformBlockRun(text: string): string | null {
  if (text.length === 0) {
    return null
  }
  const ch = text[0]!
  for (let i = 1; i < text.length; i++) {
    if (text[i] !== ch) {
      return null
    }
  }
  const code = ch.codePointAt(0) ?? 0
  if (code === 0x2580) {
    return gradient('bottom', 50, true)
  }
  if (code >= 0x2581 && code <= 0x2588) {
    const eighths = code - 0x2580
    return gradient('bottom', eighths * 12.5, false)
  }
  if (code >= 0x2589 && code <= 0x258f) {
    const eighths = 8 - (code - 0x2588)
    return gradient('right', eighths * 12.5, true)
  }
  if (code === 0x2590) {
    return gradient('right', 50, false)
  }
  if (code === 0x2594) {
    return gradient('bottom', 12.5, true)
  }
  if (code === 0x2595) {
    return gradient('right', 12.5, false)
  }
  return null
}

function clearBlockFill(span: HTMLElement): void {
  if (!span.hasAttribute(FILL_ATTR)) {
    return
  }
  const originalColor = span.getAttribute(INLINE_FG_ATTR)
  const originalDecorationColor = span.getAttribute(INLINE_DECORATION_FG_ATTR)
  // Any other inline color was set after the fill and is the span's current foreground.
  const ownsColor = span.style.color === 'transparent'
  const ownsDecorationColor =
    originalDecorationColor !== null && span.style.textDecorationColor === `var(${BLOCK_FG_VAR})`
  span.removeAttribute(FILL_ATTR)
  span.removeAttribute(INLINE_FG_ATTR)
  span.removeAttribute(INLINE_DECORATION_FG_ATTR)
  span.style.removeProperty('background-image')
  span.style.removeProperty('background-size')
  span.style.removeProperty('background-repeat')
  span.style.removeProperty(BLOCK_FG_VAR)
  if (ownsDecorationColor) {
    if (originalDecorationColor) {
      span.style.textDecorationColor = originalDecorationColor
    } else {
      span.style.removeProperty('text-decoration-color')
    }
  }
  if (!ownsColor) {
    return
  }
  if (originalColor) {
    span.style.color = originalColor
  } else {
    span.style.removeProperty('color')
  }
}

type RenderedRows = { start: number; end: number }

export function applyDomBlockFills(root: ParentNode, range?: RenderedRows): void {
  if (typeof root.querySelectorAll !== 'function') {
    return
  }
  const rows = root.querySelector('.xterm-rows')
  if (!rows) {
    return
  }
  const start = range?.start ?? 0
  const end = Math.min(range?.end ?? rows.children.length - 1, rows.children.length - 1)
  const targetRows: Element[] = []
  for (let row = start; row <= end; row++) {
    targetRows.push(rows.children[row]!)
  }
  fillBlockRows(targetRows)
}

type BlockFillWrite = {
  span: HTMLElement
  text: string
  fill: string
  fg: string
  inlineFg: string
  ownsColor: boolean
  isBlockCursor: boolean
}

/** Batch all getComputedStyle reads before any inline style mutations to avoid style recalc thrashing. */
function fillBlockRows(rows: Iterable<Element>): void {
  const clears: HTMLElement[] = []
  const writes: BlockFillWrite[] = []
  for (const row of rows) {
    const spans = row.querySelectorAll<HTMLElement>('span')
    for (let i = 0, n = spans.length; i < n; i++) {
      const span = spans[i]!
      const text = span.textContent ?? ''
      const fill = backgroundImageForUniformBlockRun(text)
      if (!fill) {
        if (span.hasAttribute(FILL_ATTR)) {
          clears.push(span)
        }
        continue
      }
      const inlineFg = span.style.color
      const ownsColor = span.hasAttribute(FILL_ATTR) && inlineFg === 'transparent'
      // xterm's cursor CSS sets a block cursor's `color` (blinking or not), so its fill follows currentColor.
      const isBlockCursor = span.classList.contains('xterm-cursor-block')
      if (span.getAttribute(FILL_ATTR) === text && (ownsColor || isBlockCursor)) {
        continue
      }
      let fg: string
      if (isBlockCursor) {
        fg = 'currentColor'
      } else if (ownsColor) {
        fg = span.style.getPropertyValue(BLOCK_FG_VAR)
      } else {
        fg =
          inlineFg || (typeof getComputedStyle === 'function' ? getComputedStyle(span).color : '')
      }
      if (!fg) {
        continue
      }
      writes.push({ span, text, fill, fg, inlineFg, ownsColor, isBlockCursor })
    }
  }
  for (const span of clears) {
    clearBlockFill(span)
  }
  for (const write of writes) {
    applyBlockFillWrite(write)
  }
}

function applyBlockFillWrite({
  span,
  text,
  fill,
  fg,
  inlineFg,
  ownsColor,
  isBlockCursor
}: BlockFillWrite): void {
  if (!ownsColor) {
    span.setAttribute(INLINE_FG_ATTR, inlineFg)
  }
  // Hiding the font glyph must not hide decorations that use currentColor.
  const inlineDecorationColor = span.style.textDecorationColor
  if (
    !inlineDecorationColor ||
    inlineDecorationColor === 'currentcolor' ||
    inlineDecorationColor === 'initial' ||
    inlineDecorationColor === 'unset'
  ) {
    span.setAttribute(INLINE_DECORATION_FG_ATTR, inlineDecorationColor)
    span.style.textDecorationColor = `var(${BLOCK_FG_VAR})`
  }
  span.setAttribute(FILL_ATTR, text)
  span.style.setProperty(BLOCK_FG_VAR, fg)
  if (!isBlockCursor) {
    span.style.color = 'transparent'
  }
  span.style.backgroundImage = fill
  span.style.backgroundSize = `${100 / text.length}% 100%`
  span.style.backgroundRepeat = 'repeat-x'
}

function collectAddedBlockRows(node: Node, rows: Set<HTMLElement>): void {
  if (!(node instanceof HTMLElement)) {
    return
  }
  if (node.parentElement?.classList.contains('xterm-rows')) {
    rows.add(node)
    return
  }
  const containers = node.matches('.xterm-rows') ? [node] : node.querySelectorAll('.xterm-rows')
  for (const container of containers) {
    for (const row of container.children) {
      if (row instanceof HTMLElement) {
        rows.add(row)
      }
    }
  }
}

export function attachDomBlockFill(terminal: { element?: HTMLElement | undefined }): () => void {
  const root = terminal.element
  if (!root || typeof MutationObserver === 'undefined') {
    return () => undefined
  }
  applyDomBlockFills(root)
  // DOM focus, selection and link paints replace rows without xterm's public onRender event.
  const observer = new MutationObserver((records) => {
    const rows = new Set<HTMLElement>()
    for (const record of records) {
      const row =
        record.target instanceof HTMLElement ? record.target.closest('.xterm-rows > div') : null
      if (row instanceof HTMLElement) {
        rows.add(row)
        continue
      }
      for (const node of record.addedNodes) {
        collectAddedBlockRows(node, rows)
      }
    }
    const connectedRows: HTMLElement[] = []
    for (const row of rows) {
      if (root.contains(row)) {
        connectedRows.push(row)
      }
    }
    if (connectedRows.length > 0) {
      fillBlockRows(connectedRows)
    }
  })
  observer.observe(root, { childList: true, subtree: true })
  return () => observer.disconnect()
}
