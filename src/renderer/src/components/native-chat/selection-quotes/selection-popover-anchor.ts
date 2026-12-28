import { getOverflowAncestors } from '@floating-ui/dom'

/** The popover's `collisionPadding`; Radix also hides an anchor within it of a clipping edge. */
export const SELECTION_POPOVER_PADDING = 8
const VISIBLE_INSET = SELECTION_POPOVER_PADDING + 1

export type SelectionPopoverAnchor = {
  getBoundingClientRect: () => DOMRect
  contextElement?: Element
}

/** A point that follows `range` as it scrolls: `point`, or the selection's end without one. */
export function selectionPopoverAnchor(
  range: Range,
  point: { x: number; y: number } | null
): SelectionPopoverAnchor {
  const contextElement = scrollContextOf(range)
  const held = range.getBoundingClientRect()
  const end = [...range.getClientRects()].at(-1) ?? held
  const shown = clampToVisible(point ?? { x: end.right, y: end.top }, contextElement)
  const dx = shown.x - held.left
  const dy = shown.y - held.top
  return {
    getBoundingClientRect: () => {
      const now = range.getBoundingClientRect()
      return new DOMRect(now.left + dx, now.top + dy)
    },
    contextElement
  }
}

/** The outermost element at the selection's start that isn't around all of it, so a code block it runs out of doesn't clip it. */
function scrollContextOf(range: Range): Element | undefined {
  const common = range.commonAncestorContainer
  let node: Node | null = range.startContainer
  while (node && node !== common && node.parentNode !== common) {
    node = node.parentNode
  }
  return node instanceof Element ? node : (node?.parentElement ?? undefined)
}

// Why: a drag often ends in the margin or over the composer, where `hideWhenDetached` reads the point as scrolled away.
function clampToVisible(
  point: { x: number; y: number },
  context: Element | undefined
): { x: number; y: number } {
  let { x, y } = point
  for (const ancestor of context ? getOverflowAncestors(context) : []) {
    if (!(ancestor instanceof Element)) {
      continue
    }
    const box = ancestor.getBoundingClientRect()
    const left = box.left + ancestor.clientLeft
    const top = box.top + ancestor.clientTop
    x = Math.max(left + VISIBLE_INSET, Math.min(x, left + ancestor.clientWidth - VISIBLE_INSET))
    y = Math.max(top + VISIBLE_INSET, Math.min(y, top + ancestor.clientHeight - VISIBLE_INSET))
  }
  return { x, y }
}
