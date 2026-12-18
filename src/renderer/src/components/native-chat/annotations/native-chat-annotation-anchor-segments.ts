import {
  firstDirectSummary,
  isClosedDetails,
  isHiddenLeaf,
  isOwnSubtreeHidden,
  isSelectableElement,
  type StyleCaches
} from '../../../../../shared/native-chat/input/quotes/selection-dom-visibility'

export type StableAnnotationSegment =
  | { kind: 'text'; node: Text; text: string }
  | { kind: 'formula'; element: Element; text: string }

export const UNSELECTABLE_SELECTOR = '[data-native-chat-secret], .select-none'
export const EXCLUDED_SELECTOR =
  '.select-none, .sr-only, [aria-hidden="true"], [hidden], [data-native-chat-secret], button, input, textarea, script, style, svg'

function collectStableSegments(
  node: Node,
  caches: StyleCaches,
  out: StableAnnotationSegment[]
): void {
  if (node instanceof Text) {
    const parent = node.parentElement
    if (parent && !isHiddenLeaf(parent, caches) && node.data.length > 0) {
      out.push({ kind: 'text', node, text: node.data })
    }
    return
  }
  if (!(node instanceof Element)) {
    return
  }
  const formula = node.getAttribute('data-math-source')
  if (formula !== null) {
    if (
      !node.matches(UNSELECTABLE_SELECTOR) &&
      !isHiddenLeaf(node, caches) &&
      isSelectableElement(node, caches) &&
      formula.length > 0
    ) {
      out.push({ kind: 'formula', element: node, text: formula })
    }
    return
  }
  if (
    node.matches(EXCLUDED_SELECTOR) ||
    isOwnSubtreeHidden(node, caches) ||
    !isSelectableElement(node, caches)
  ) {
    return
  }
  if (isClosedDetails(node)) {
    const summary = firstDirectSummary(node, caches)
    if (summary) {
      collectStableSegments(summary, caches, out)
    }
    return
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    collectStableSegments(child, caches, out)
  }
}

export function stableSourceSegments(
  source: Element,
  caches: StyleCaches
): StableAnnotationSegment[] {
  const segments: StableAnnotationSegment[] = []
  for (let child = source.firstChild; child; child = child.nextSibling) {
    collectStableSegments(child, caches, segments)
  }
  return segments
}

export function stableSegmentsText(segments: readonly StableAnnotationSegment[]): string {
  return segments.map((segment) => segment.text).join('')
}

export function offsetInStableSegments(
  document: Document,
  segments: readonly StableAnnotationSegment[],
  container: Node,
  offset: number,
  side: 'start' | 'end'
): number {
  const point = document.createRange()
  point.setStart(container, offset)
  point.collapse(true)
  const segRange = document.createRange()
  let position = 0
  for (const segment of segments) {
    if (segment.kind === 'text' && segment.node === container) {
      return position + Math.min(Math.max(offset, 0), segment.text.length)
    }
    segRange.selectNode(segment.kind === 'text' ? segment.node : segment.element)
    if (segRange.compareBoundaryPoints(Range.END_TO_END, point) <= 0) {
      position += segment.text.length
      continue
    }
    if (segRange.compareBoundaryPoints(Range.START_TO_START, point) >= 0) {
      return position
    }
    return side === 'end' ? position + segment.text.length : position
  }
  return position
}

export function rangeInStableSegments(
  source: Element,
  segments: readonly StableAnnotationSegment[],
  offset: number,
  length: number
): Range | null {
  const range = source.ownerDocument.createRange()
  let position = 0
  let started = false
  for (const segment of segments) {
    const end = position + segment.text.length
    if (!started && offset < end) {
      if (segment.kind === 'formula') {
        if (offset !== position) {
          return null
        }
        range.setStartBefore(segment.element)
      } else {
        range.setStart(segment.node, offset - position)
      }
      started = true
    }
    if (started && offset + length <= end) {
      if (segment.kind === 'formula') {
        if (offset + length !== end) {
          return null
        }
        range.setEndAfter(segment.element)
      } else {
        range.setEnd(segment.node, offset + length - position)
      }
      return range
    }
    position = end
  }
  return null
}
