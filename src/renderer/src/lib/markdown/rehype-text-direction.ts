import type { Element, ElementContent, Root, Text } from 'hast'
import {
  TextDirectionTally,
  ltrRunRanges,
  type TextDirection
} from '../../../../shared/text-direction/text-direction'

/** Blocks laid out in the direction of their own text. */
const DIRECTED_TAGS = new Set([
  'p',
  'li',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'table',
  'th',
  'td',
  'dl',
  'dt',
  'dd',
  'details',
  'summary',
  'figcaption',
  'caption'
])
/** Code and similar runs are always left to right and do not vote on their block's direction. */
const LTR_TAGS = new Set(['pre', 'code', 'kbd', 'samp'])
const UNCOUNTED_TAGS = new Set([...LTR_TAGS, 'svg', 'math', 'script', 'style'])
const LIST_TAGS = new Set(['ul', 'ol'])
/** Blocks whose text sits in child blocks; Latin runs are isolated inside those children. */
const CONTAINER_TAGS = new Set([...LIST_TAGS, 'table', 'dl'])

function classNames(element: Element): string[] {
  const value = element.properties.className
  return Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : []
}

function isUncounted(element: Element): boolean {
  return (
    UNCOUNTED_TAGS.has(element.tagName) ||
    classNames(element).some(
      (name) => name === 'katex' || name === 'math-inline' || name === 'math-display'
    )
  )
}

function tallyText(node: Element | ElementContent, tally: TextDirectionTally): void {
  if (node.type === 'text') {
    tally.add(node.value)
    return
  }
  if (node.type !== 'element' || isUncounted(node)) {
    return
  }
  for (const child of node.children) {
    tallyText(child, tally)
  }
}

function blockDirection(element: Element): TextDirection | null {
  const tally = new TextDirectionTally()
  // A list item's own words decide its side; a nested list decides its own.
  const skipLists = element.tagName === 'li'
  for (const child of element.children) {
    if (skipLists && child.type === 'element' && LIST_TAGS.has(child.tagName)) {
      continue
    }
    tallyText(child, tally)
  }
  return tally.result()
}

function isolateLtrRuns(text: Text): ElementContent[] {
  const value = text.value
  const ranges = ltrRunRanges(value)
  if (ranges.length === 0) {
    return [text]
  }
  const parts: ElementContent[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) {
      parts.push({ type: 'text', value: value.slice(cursor, start) })
    }
    parts.push({
      type: 'element',
      tagName: 'bdi',
      properties: { dir: 'ltr' },
      children: [{ type: 'text', value: value.slice(start, end) }]
    })
    cursor = end
  }
  if (cursor < value.length) {
    parts.push({ type: 'text', value: value.slice(cursor) })
  }
  return parts
}

/** Inside right-to-left text, a Latin run such as `~/.orca`, `@name` or `Node.js 22` keeps its
 *  own order; otherwise its punctuation would resolve right to left and move to the wrong end. */
function isolateLtrRunsIn(element: Element): void {
  const children: ElementContent[] = []
  let changed = false
  for (const child of element.children) {
    if (child.type === 'text') {
      const parts = isolateLtrRuns(child)
      changed ||= parts.length !== 1 || parts[0] !== child
      children.push(...parts)
      continue
    }
    if (
      child.type === 'element' &&
      child.tagName !== 'a' &&
      !isUncounted(child) &&
      !DIRECTED_TAGS.has(child.tagName) &&
      child.properties.dir === undefined
    ) {
      isolateLtrRunsIn(child)
    }
    children.push(child)
  }
  if (changed) {
    element.children = children
  }
}

function visit(node: Root | Element, inheritedRtl: boolean): void {
  for (const child of node.children) {
    if (child.type !== 'element') {
      continue
    }
    let rtl = inheritedRtl
    const authored = child.properties.dir
    if (LTR_TAGS.has(child.tagName)) {
      // Code inside a block keeps the block's `dir`.
      if (authored === undefined) {
        child.properties.dir = 'ltr'
      }
      continue
    }
    if (DIRECTED_TAGS.has(child.tagName)) {
      const direction = authored === 'ltr' || authored === 'rtl' ? authored : blockDirection(child)
      if (direction && authored === undefined) {
        child.properties.dir = direction
      }
      rtl = direction ? direction === 'rtl' : inheritedRtl
      if (rtl && !CONTAINER_TAGS.has(child.tagName)) {
        isolateLtrRunsIn(child)
      }
    } else if (child.tagName === 'a' && authored === undefined && inheritedRtl) {
      // A link label is one unit: an English label keeps its order inside right-to-left prose.
      const tally = new TextDirectionTally()
      tallyText(child, tally)
      const direction = tally.result()
      if (direction) {
        child.properties.dir = direction
      }
      continue
    }
    visit(child, rtl)
  }
}

/**
 * Gives markdown blocks a `dir` from their own words, so Persian, Arabic and Hebrew paragraphs,
 * list items, quotes and table cells read right to left beside English ones, and keeps code left
 * to right. Runs after sanitize so the attributes it adds are kept.
 */
export function rehypeTextDirection(): (tree: Root) => void {
  return (tree) => visit(tree, false)
}
