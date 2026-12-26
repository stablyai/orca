import {
  elementPreservesNewlines,
  firstDirectSummary,
  isClosedDetails,
  isCollapsibleWhitespaceOnly,
  isHiddenLeaf,
  isOwnSubtreeHidden,
  isSelectableElement,
  type StyleCaches
} from '../../../../../shared/native-chat/input/quotes/selection-dom-visibility'

export type StableAnnotationSegment =
  | { kind: 'text'; node: Text; text: string; breakBefore?: boolean }
  | { kind: 'formula'; element: Element; text: string; breakBefore?: boolean }

export const UNSELECTABLE_SELECTOR = '[data-native-chat-secret], .select-none'
export const EXCLUDED_SELECTOR =
  '.select-none, .sr-only, [aria-hidden="true"], [hidden], [data-native-chat-secret], button, input, textarea, script, style, svg'

const BLOCK_BOUNDARY_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'DIV',
  'BLOCKQUOTE',
  'PRE',
  'HR',
  'SECTION',
  'DETAILS',
  'SUMMARY',
  'DL',
  'DT',
  'DD',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR'
])

/** Whole-document markdown inserts `\n` text nodes between block siblings; block-by-block streaming does not. */
export function isInterBlockWhitespace(node: Text, parent: Element, caches: StyleCaches): boolean {
  if (!isCollapsibleWhitespaceOnly(node.data) || elementPreservesNewlines(parent, caches)) {
    return false
  }
  const prev = node.previousSibling
  const next = node.nextSibling
  return (
    (prev instanceof Element && BLOCK_BOUNDARY_TAGS.has(prev.tagName)) ||
    (next instanceof Element && BLOCK_BOUNDARY_TAGS.has(next.tagName))
  )
}

type SegmentCollector = {
  out: StableAnnotationSegment[]
  passage?: Element
  pendingBreak: boolean
}

function collectStableSegments(node: Node, caches: StyleCaches, collector: SegmentCollector): void {
  if (node instanceof Text) {
    const parent = node.parentElement
    if (
      parent &&
      !isHiddenLeaf(parent, caches) &&
      node.data.length > 0 &&
      !isInterBlockWhitespace(node, parent, caches)
    ) {
      collector.out.push({
        kind: 'text',
        node,
        text: node.data,
        ...(collector.pendingBreak && collector.out.length > 0 ? { breakBefore: true } : {})
      })
      collector.pendingBreak = false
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
      const displayBlock =
        node.ownerDocument.defaultView?.getComputedStyle?.(node)?.display === 'block'
      if (displayBlock) {
        collector.pendingBreak = true
      }
      collector.out.push({
        kind: 'formula',
        element: node,
        text: formula,
        ...(collector.pendingBreak && collector.out.length > 0 ? { breakBefore: true } : {})
      })
      collector.pendingBreak = displayBlock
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
  if (node.tagName === 'BR') {
    collector.pendingBreak = true
    return
  }
  const isBreakElement =
    BLOCK_BOUNDARY_TAGS.has(node.tagName) || node.tagName === 'TD' || node.tagName === 'TH'
  if (isBreakElement) {
    collector.pendingBreak = true
  }
  if (
    isClosedDetails(node) ||
    (node.tagName === 'DETAILS' && !node.contains(collector.passage ?? null))
  ) {
    const summary = firstDirectSummary(node, caches)
    if (summary) {
      collectStableSegments(summary, caches, collector)
    }
  } else {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      collectStableSegments(child, caches, collector)
    }
  }
  if (isBreakElement) {
    collector.pendingBreak = true
  }
}

export function stableSourceSegments(
  source: Element,
  caches: StyleCaches,
  passage?: Element
): StableAnnotationSegment[] {
  const collector: SegmentCollector = { out: [], pendingBreak: false, passage }
  for (let child = source.firstChild; child; child = child.nextSibling) {
    collectStableSegments(child, caches, collector)
  }
  return collector.out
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
