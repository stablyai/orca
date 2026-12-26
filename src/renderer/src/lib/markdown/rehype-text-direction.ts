import type { Element, ElementContent, Root, Text } from 'hast'
import {
  LTR_RUN_BREAK,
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
/** Void elements that separate the words on either side. */
const WORD_BREAK_TAGS = new Set(['br', 'hr', 'img'])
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

/** Joins a block's words so a word split by formatting, such as `ab**cd**`, votes once. */
function collectText(node: Element | ElementContent, parts: string[]): void {
  if (node.type === 'text') {
    parts.push(node.value)
    return
  }
  if (node.type !== 'element') {
    return
  }
  if (isUncounted(node) || DIRECTED_TAGS.has(node.tagName) || WORD_BREAK_TAGS.has(node.tagName)) {
    parts.push(' ')
  }
  if (isUncounted(node)) {
    return
  }
  for (const child of node.children) {
    collectText(child, parts)
  }
  if (DIRECTED_TAGS.has(node.tagName)) {
    parts.push(' ')
  }
}

function textDirection(nodes: readonly (Element | ElementContent)[]): TextDirection | null {
  const parts: string[] = []
  for (const node of nodes) {
    collectText(node, parts)
  }
  const tally = new TextDirectionTally()
  tally.add(parts.join(''))
  return tally.result()
}

function blockDirection(element: Element): TextDirection | null {
  // A list item's own words decide its side; a nested list decides its own.
  const skipLists = element.tagName === 'li'
  return textDirection(
    element.children.filter(
      (child) => !(skipLists && child.type === 'element' && LIST_TAGS.has(child.tagName))
    )
  )
}

function isolateLtrRuns(text: Text, ranges: [number, number][]): ElementContent[] {
  const value = text.value
  const parts: ElementContent[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) {
      parts.push({ type: 'text', value: value.slice(cursor, start) })
    }
    parts.push({
      type: 'element',
      tagName: 'span',
      properties: { dir: 'ltr', dataBidiRun: '' },
      children: [{ type: 'text', value: value.slice(start, end) }]
    })
    cursor = end
  }
  if (cursor < value.length) {
    parts.push({ type: 'text', value: value.slice(cursor) })
  }
  return parts
}

type TextSlot = {
  parent: Element
  node: Text
  start: number
}

/** Inside right-to-left text, a Latin run such as `~/.orca`, `@name` or `Node.js 22` keeps its
 *  own order; otherwise its punctuation would resolve right to left and move to the wrong end.
 *  Runs are found over the joined text, so `foo(**bar**)` stays one run across the formatting,
 *  and embedded rather than isolated (see main.css) so the pieces join up. */
function isolateLtrRunsIn(element: Element): void {
  const slots: TextSlot[] = []
  let joined = ''
  const collect = (parent: Element): void => {
    for (const child of parent.children) {
      if (child.type === 'text') {
        slots.push({ parent, node: child, start: joined.length })
        joined += child.value
      } else if (child.type === 'element') {
        if (
          child.tagName !== 'a' &&
          !isUncounted(child) &&
          !DIRECTED_TAGS.has(child.tagName) &&
          child.properties.dir === undefined
        ) {
          collect(child)
        } else {
          joined += LTR_RUN_BREAK
        }
      }
    }
  }
  collect(element)
  const ranges = ltrRunRanges(joined)
  if (ranges.length === 0) {
    return
  }
  const replacements = new Map<Text, ElementContent[]>()
  for (const { node, start } of slots) {
    const end = start + node.value.length
    const local: [number, number][] = []
    for (const [from, to] of ranges) {
      if (from < end && to > start) {
        local.push([Math.max(from, start) - start, Math.min(to, end) - start])
      }
    }
    if (local.length > 0) {
      replacements.set(node, isolateLtrRuns(node, local))
    }
  }
  for (const parent of new Set(slots.map((slot) => slot.parent))) {
    const children: ElementContent[] = []
    let changed = false
    for (const child of parent.children) {
      const parts = child.type === 'text' ? replacements.get(child) : undefined
      if (parts) {
        changed = true
        for (const part of parts) {
          children.push(part)
        }
      } else {
        children.push(child)
      }
    }
    if (changed) {
      parent.children = children
    }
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
      const direction = textDirection(child.children)
      if (direction) {
        child.properties.dir = direction
        if (direction === 'rtl') {
          isolateLtrRunsIn(child)
        }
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
