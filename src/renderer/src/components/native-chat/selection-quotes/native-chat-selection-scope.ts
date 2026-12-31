import {
  boundaryChild,
  trimZeroOverlapFormulaEndpoints
} from '#shared/markdown/markdown-math-overlap'
import { HIDDEN_SELECTOR } from '#shared/markdown/markdown-math-selection'
import {
  createStyleCaches,
  enclosingClosedDetailsBody,
  isHiddenLeaf,
  isSelectableElement,
  LINE_BLOCK_TAGS,
  type StyleCaches
} from '#shared/native-chat/input/quotes/selection-dom-visibility'
import {
  boundedRangeInRoot,
  findFirstEdge,
  findLastEdge,
  resolveEdgeClampPoint
} from '#shared/native-chat/input/quotes/selection-edge-walker'

export type SelectionWalk = { range: Range; caches: StyleCaches }

export const IMAGE_SOURCE_ATTRIBUTE = 'data-markdown-image-src'
export const CODE_BLOCK_SELECTOR = '[data-mermaid-source], [data-native-chat-code-block], pre'
const BLOCK_SELECTOR = [...LINE_BLOCK_TAGS, 'td', 'th'].join(',').toLowerCase()

/** Moves the endpoints onto selected content, so a triple click does not reach into the next block. */
export function visibleRange(sourceRange: Range, root: Element): Range | null {
  const range = visibleTextRange(sourceRange, root)
  // An image that is not drawn yet is an empty box, which the shared edge search does not see.
  const caches = createStyleCaches()
  const images = [...root.querySelectorAll(`[${IMAGE_SOURCE_ATTRIBUTE}]`)].filter(
    (image) => containsNode(sourceRange, image) && !isHiddenLeaf(image, caches)
  )
  const first = images[0]
  const last = images.at(-1)
  if (!first || !last) {
    return range
  }
  const extended = range ?? document.createRange()
  if (!range || range.comparePoint(first, 0) < 0) {
    extended.setStartBefore(first)
  }
  if (!range || range.comparePoint(last, last.childNodes.length) > 0) {
    extended.setEndAfter(last)
  }
  return extended
}

function containsNode(range: Range, node: Node): boolean {
  const around = document.createRange()
  around.selectNode(node)
  return (
    range.compareBoundaryPoints(Range.START_TO_START, around) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, around) >= 0
  )
}

function visibleTextRange(sourceRange: Range, root: Element): Range | null {
  const range = boundedRangeInRoot(sourceRange, root)
  if (!range) {
    return null
  }
  const trim = trimZeroOverlapFormulaEndpoints(range)
  if (trim?.empty) {
    return null
  }
  if (trim) {
    range.setStart(trim.startNode, trim.startOffset)
    range.setEnd(trim.endNode, trim.endOffset)
  }
  const caches = createStyleCaches()
  const first = findFirstEdge(range, caches, true, false)
  const last = findLastEdge(range, caches, true, false)
  const start = first && resolveEdgeClampPoint(first, 'start')
  const end = last && resolveEdgeClampPoint(last, 'end')
  if (!start || !end) {
    return null
  }
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return range.collapsed ? null : range
}

/** The element to convert, and whether its own marker (heading, list, fence) belongs in the copy. */
export function selectionScope(
  common: Element,
  root: Element,
  walk: SelectionWalk
): { element: Element; whole: boolean } {
  const code = common.closest(CODE_BLOCK_SELECTOR)
  if (code && root.contains(code)) {
    return { element: code.closest('[data-native-chat-code-block]') ?? code, whole: true }
  }
  const cell = common.closest('td, th')
  if (cell && root.contains(cell)) {
    return { element: cell, whole: false }
  }
  const block = common.closest(BLOCK_SELECTOR)
  if (!block || !root.contains(block)) {
    return { element: root, whole: true }
  }
  let element = block
  let whole = selectsSeveralBlocks(block, walk) || coversText(block, walk)
  while (
    whole &&
    element !== root &&
    element.parentElement &&
    root.contains(element.parentElement) &&
    coversText(element.parentElement, walk)
  ) {
    element = element.parentElement
  }
  if (/^(LI|TR|THEAD|TBODY|TFOOT)$/.test(element.tagName) && whole) {
    element = element.closest(element.tagName === 'LI' ? 'ul, ol' : 'table') ?? element
  }
  return { element, whole }
}

function selectsSeveralBlocks(block: Element, { range }: SelectionWalk): boolean {
  return [...block.querySelectorAll(BLOCK_SELECTOR)].some((node) => range.intersectsNode(node))
}

/** Whether no visible text of `element` is left outside the range. */
function coversText(element: Element, { range, caches }: SelectionWalk): boolean {
  const before = element.ownerDocument.createRange()
  before.setStart(element, 0)
  before.setEnd(range.startContainer, range.startOffset)
  const after = element.ownerDocument.createRange()
  after.setStart(range.endContainer, range.endOffset)
  after.setEnd(element, element.childNodes.length)
  return [before, after].every(
    (outside) => outside.collapsed || !findFirstEdge(outside, caches, false, false)
  )
}

export function selectedChildren(parent: Node, { range }: SelectionWalk): Node[] {
  const start = parent.contains(range.startContainer)
    ? boundaryChild(parent, range.startContainer, range.startOffset)
    : undefined
  const end = parent.contains(range.endContainer)
    ? boundaryChild(parent, range.endContainer, range.endOffset)
    : undefined
  const stop = end ? (end.partial ? (end.child?.nextSibling ?? null) : end.child) : null
  const children: Node[] = []
  for (
    let child = start ? start.child : parent.firstChild;
    child && child !== stop;
    child = child.nextSibling
  ) {
    children.push(child)
  }
  return children
}

export function selectedText(node: Text, { range, caches }: SelectionWalk): string {
  const parent = node.parentElement
  if (
    !parent ||
    isHiddenLeaf(parent, caches) ||
    !isSelectableElement(parent, caches) ||
    // Text directly in a closed disclosure has no hidden element of its own.
    enclosingClosedDetailsBody(node, caches)
  ) {
    return ''
  }
  return node.data.slice(
    node === range.startContainer ? range.startOffset : 0,
    node === range.endContainer ? range.endOffset : undefined
  )
}

export function rawText(node: Node, walk: SelectionWalk): string {
  if (node instanceof Text) {
    return selectedText(node, walk)
  }
  if (node instanceof Element) {
    if (node.matches(HIDDEN_SELECTOR)) {
      return ''
    }
    if (node.tagName === 'BR') {
      return '\n'
    }
    // Highlighted code has an element per token; reading a style for each stalls on a long block.
    if (
      !node.contains(walk.range.startContainer) &&
      !node.contains(walk.range.endContainer) &&
      !node.querySelector(`${HIDDEN_SELECTOR}, br`)
    ) {
      return node.textContent
    }
  }
  return selectedChildren(node, walk)
    .map((child) => rawText(child, walk))
    .join('')
}
