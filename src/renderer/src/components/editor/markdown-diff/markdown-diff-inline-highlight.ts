import { diffWordsWithSpace } from 'diff'
import type { Element, ElementContent, Root, Text } from 'hast'

const INLINE_DIFF_MAX_CHARS = 24_000
const INLINE_DIFF_MAX_EDIT_LENGTH = 500
const INLINE_DIFF_TIMEOUT_MS = 25

// HTML forbids phrasing elements like <span> as direct children of these structural containers.
const STRUCTURAL_CONTAINER_TAGS = new Set([
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'colgroup',
  'ul',
  'ol',
  'dl'
])

// Insert virtual token boundaries around cells/items so adjacent cells never fuse into one word.
const CELL_BOUNDARY_TAGS = new Set([
  'td',
  'th',
  'li',
  'dt',
  'dd',
  'p',
  'tr',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6'
])

type TextSlot = {
  parent: Root | Element
  node: Text
  start: number
  end: number
}

type TextRange = {
  start: number
  end: number
}

function hasProtectedClass(node: Element): boolean {
  const raw = node.properties.className
  const classes = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? [raw] : []
  for (const token of classes) {
    if (
      token === 'katex' ||
      token === 'katex-display' ||
      token === 'katex-mathml' ||
      token === 'katex-html' ||
      token === 'language-mermaid' ||
      token === 'language-carousel'
    ) {
      return true
    }
  }
  return false
}

function collectTextSlots(root: Root): { slots: TextSlot[]; text: string } {
  const slots: TextSlot[] = []
  let offset = 0
  const parts: string[] = []

  const pushBoundary = (): void => {
    if (offset > 0 && parts.at(-1) !== '\n') {
      parts.push('\n')
      offset += 1
    }
  }

  const visit = (parent: Root | Element): void => {
    const canWrapTextChildren =
      parent.type !== 'element' || !STRUCTURAL_CONTAINER_TAGS.has(parent.tagName)
    for (const child of parent.children) {
      if (child.type === 'text') {
        if (!canWrapTextChildren) {
          continue
        }
        const len = child.value.length
        if (len > 0) {
          slots.push({ parent, node: child, start: offset, end: offset + len })
          parts.push(child.value)
          offset += len
        }
        continue
      }
      if (child.type === 'element' && !hasProtectedClass(child)) {
        const isBoundary = CELL_BOUNDARY_TAGS.has(child.tagName)
        if (isBoundary) {
          pushBoundary()
        }
        visit(child)
        if (isBoundary) {
          pushBoundary()
        }
      }
    }
  }

  visit(root)
  return { slots, text: parts.join('') }
}

function mergeRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) {
    return ranges
  }
  const merged: TextRange[] = [ranges[0]]
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged.at(-1)
    const curr = ranges[i]
    if (prev && curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end)
    } else {
      merged.push({ ...curr })
    }
  }
  return merged
}

function buildHighlightElement(text: string, className: string): Element {
  return {
    type: 'element',
    tagName: 'span',
    properties: { className: [className] },
    children: [{ type: 'text', value: text }]
  }
}

function applyHighlightsToTree(slots: TextSlot[], ranges: TextRange[], className: string): void {
  if (slots.length === 0 || ranges.length === 0) {
    return
  }
  const merged = mergeRanges(ranges)
  const replacementsByParent = new Map<Root | Element, Map<Text, ElementContent[]>>()
  let rangeIndex = 0

  for (const slot of slots) {
    while (rangeIndex < merged.length && merged[rangeIndex].end <= slot.start) {
      rangeIndex += 1
    }
    if (rangeIndex >= merged.length || merged[rangeIndex].start >= slot.end) {
      continue
    }

    const pieces: ElementContent[] = []
    let cursor = slot.start
    let probe = rangeIndex

    while (probe < merged.length && merged[probe].start < slot.end) {
      const overlapStart = Math.max(cursor, merged[probe].start)
      const overlapEnd = Math.min(slot.end, merged[probe].end)
      if (overlapStart > cursor) {
        pieces.push({
          type: 'text',
          value: slot.node.value.slice(cursor - slot.start, overlapStart - slot.start)
        })
      }
      if (overlapEnd > overlapStart) {
        pieces.push(
          buildHighlightElement(
            slot.node.value.slice(overlapStart - slot.start, overlapEnd - slot.start),
            className
          )
        )
      }
      cursor = overlapEnd
      if (merged[probe].end <= slot.end) {
        probe += 1
      } else {
        break
      }
    }

    if (cursor < slot.end) {
      pieces.push({ type: 'text', value: slot.node.value.slice(cursor - slot.start) })
    }

    let parentMap = replacementsByParent.get(slot.parent)
    if (!parentMap) {
      parentMap = new Map()
      replacementsByParent.set(slot.parent, parentMap)
    }
    parentMap.set(slot.node, pieces)
  }

  for (const [parent, replacements] of replacementsByParent) {
    const nextChildren: ElementContent[] = []
    for (const child of parent.children) {
      if (child.type === 'text') {
        const replacement = replacements.get(child)
        if (replacement) {
          nextChildren.push(...replacement)
          continue
        }
      }
      nextChildren.push(child as ElementContent)
    }
    parent.children = nextChildren
  }
}

/** Annotate changed text runs directly in already-sanitized HAST trees without raw HTML injection. */
export function annotateInlineDiffTrees(leftTree: Root, rightTree: Root): void {
  const left = collectTextSlots(leftTree)
  const right = collectTextSlots(rightTree)
  if (
    left.text.length === 0 ||
    right.text.length === 0 ||
    left.text === right.text ||
    left.text.length + right.text.length > INLINE_DIFF_MAX_CHARS
  ) {
    return
  }

  const changes = diffWordsWithSpace(left.text, right.text, {
    maxEditLength: INLINE_DIFF_MAX_EDIT_LENGTH,
    timeout: INLINE_DIFF_TIMEOUT_MS
  })
  if (!changes) {
    return
  }
  const leftRanges: TextRange[] = []
  const rightRanges: TextRange[] = []
  let leftOffset = 0
  let rightOffset = 0

  for (const part of changes) {
    const len = part.value.length
    if (part.removed) {
      if (part.value.trim().length > 0) {
        leftRanges.push({ start: leftOffset, end: leftOffset + len })
      }
      leftOffset += len
    } else if (part.added) {
      if (part.value.trim().length > 0) {
        rightRanges.push({ start: rightOffset, end: rightOffset + len })
      }
      rightOffset += len
    } else {
      leftOffset += len
      rightOffset += len
    }
  }

  applyHighlightsToTree(left.slots, leftRanges, 'markdown-diff-inline-removed')
  applyHighlightsToTree(right.slots, rightRanges, 'markdown-diff-inline-added')
}
