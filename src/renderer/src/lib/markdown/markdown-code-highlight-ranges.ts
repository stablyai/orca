import {
  getMarkdownCodeStyleSpec,
  supportsMarkdownCodeCssHighlights,
  type HighlightedMarkdownCodeIndex
} from './markdown-code-highlight'

const HIGHLIGHT_NAME_PREFIX = 'orca-code-hl-'
const STYLE_ELEMENT_ATTR = 'data-orca-code-highlights'
// Keep syntax highlights below search match highlights (priority 0) and native selection.
const SYNTAX_HIGHLIGHT_PRIORITY = -1

const injectedStyleIds = new Set<number>()
let styleSheetEl: HTMLStyleElement | null = null
const ownerRanges = new Map<symbol, Map<number, StaticRange[]>>()

function ensureStyleRule(styleId: number): void {
  if (injectedStyleIds.has(styleId) || typeof document === 'undefined' || !document.head) {
    return
  }
  const spec = getMarkdownCodeStyleSpec(styleId)
  if (!spec) {
    return
  }
  if (!styleSheetEl || !styleSheetEl.isConnected) {
    styleSheetEl = document.head.querySelector<HTMLStyleElement>(`style[${STYLE_ELEMENT_ATTR}]`)
    if (!styleSheetEl) {
      styleSheetEl = document.createElement('style')
      styleSheetEl.setAttribute(STYLE_ELEMENT_ATTR, 'true')
      document.head.appendChild(styleSheetEl)
    }
  }
  const name = `${HIGHLIGHT_NAME_PREFIX}${styleId}`
  const lightColor = spec.light ?? 'unset'
  const darkColor = spec.dark ?? 'unset'
  // Scope both direct and descendant ::highlight() so Electron (Chromium) and web (Safari/Firefox) match.
  const css = [
    `::highlight(${name}){color:${lightColor};}`,
    `.dark::highlight(${name}),.dark ::highlight(${name}),.markdown-dark::highlight(${name}),.markdown-dark ::highlight(${name}){color:${darkColor};}`,
    `.markdown-light::highlight(${name}),.markdown-light ::highlight(${name}){color:${lightColor};}`
  ].join('\n')
  styleSheetEl.appendChild(document.createTextNode(`${css}\n`))
  injectedStyleIds.add(styleId)
}

function rebuildHighlightBucket(styleId: number): void {
  if (!supportsMarkdownCodeCssHighlights()) {
    return
  }
  const name = `${HIGHLIGHT_NAME_PREFIX}${styleId}`
  let highlight: Highlight | null = null
  for (const byStyle of ownerRanges.values()) {
    const ranges = byStyle.get(styleId)
    if (!ranges || ranges.length === 0) {
      continue
    }
    if (!highlight) {
      highlight = new Highlight()
      highlight.priority = SYNTAX_HIGHLIGHT_PRIORITY
    }
    // Loop instead of spreading into new Highlight(...ranges) to avoid V8 argument stack overflow.
    for (let i = 0; i < ranges.length; i += 1) {
      highlight.add(ranges[i]!)
    }
  }
  if (highlight) {
    ensureStyleRule(styleId)
    CSS.highlights.set(name, highlight)
  } else {
    CSS.highlights.delete(name)
  }
}

export function setOwnerCodeHighlightRanges(owner: symbol, next: Map<number, StaticRange[]>): void {
  const prev = ownerRanges.get(owner)
  if (next.size === 0 && (!prev || prev.size === 0)) {
    return
  }
  const affected = new Set<number>()
  if (prev) {
    for (const id of prev.keys()) {
      affected.add(id)
    }
  }
  for (const id of next.keys()) {
    affected.add(id)
  }
  if (next.size === 0) {
    ownerRanges.delete(owner)
  } else {
    ownerRanges.set(owner, next)
  }
  for (const id of affected) {
    rebuildHighlightBucket(id)
  }
}

export function clearOwnerCodeHighlightRanges(owner: symbol): void {
  const prev = ownerRanges.get(owner)
  if (!prev) {
    return
  }
  ownerRanges.delete(owner)
  for (const id of prev.keys()) {
    rebuildHighlightBucket(id)
  }
}

type TextRunMap = {
  readonly singleNode: Text | null
  readonly nodes: Text[]
  readonly starts: number[]
  readonly ends: number[]
  readonly totalLength: number
}

function buildTextRunMap(element: HTMLElement): TextRunMap {
  // ProseMirror appends a trailing <br> after a code block's single Text node.
  if (
    element.firstChild instanceof Text &&
    (element.childNodes.length === 1 ||
      (element.childNodes.length === 2 && element.lastChild instanceof HTMLBRElement))
  ) {
    const node = element.firstChild
    return {
      singleNode: node,
      nodes: [node],
      starts: [0],
      ends: [node.data.length],
      totalLength: node.data.length
    }
  }
  const nodes: Text[] = []
  const starts: number[] = []
  const ends: number[] = []
  let offset = 0
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current) {
    if (current instanceof Text && current.data.length > 0) {
      nodes.push(current)
      starts.push(offset)
      offset += current.data.length
      ends.push(offset)
    }
    current = walker.nextNode()
  }
  return { singleNode: null, nodes, starts, ends, totalLength: offset }
}

function locateOffset(
  map: TextRunMap,
  offset: number,
  startNodeIndex: number
): { node: Text; localOffset: number; nodeIndex: number } | null {
  if (map.singleNode) {
    return {
      node: map.singleNode,
      localOffset: Math.max(0, Math.min(map.totalLength, offset)),
      nodeIndex: 0
    }
  }
  const { nodes, starts, ends } = map
  if (nodes.length === 0) {
    return null
  }
  let idx = Math.max(0, Math.min(nodes.length - 1, startNodeIndex))
  while (idx > 0 && starts[idx]! > offset) {
    idx -= 1
  }
  while (idx < nodes.length - 1 && ends[idx]! < offset) {
    idx += 1
  }
  const node = nodes[idx]!
  const localOffset = Math.max(0, Math.min(node.data.length, offset - starts[idx]!))
  return { node, localOffset, nodeIndex: idx }
}

function pushRange(buckets: Map<number, StaticRange[]>, styleId: number, range: StaticRange): void {
  let bucket = buckets.get(styleId)
  if (!bucket) {
    bucket = []
    buckets.set(styleId, bucket)
  }
  bucket.push(range)
}

export function appendCodeBlockRanges(
  element: HTMLElement,
  index: HighlightedMarkdownCodeIndex,
  dest: Map<number, StaticRange[]>
): void {
  const map = buildTextRunMap(element)
  if (map.totalLength === 0) {
    return
  }
  const { runStarts, runEnds, runStyleIds } = index
  if (map.singleNode) {
    const textNode = map.singleNode
    const maxLen = map.totalLength
    for (let r = 0; r < runStarts.length; r += 1) {
      const s = runStarts[r]!
      const e = Math.min(maxLen, runEnds[r]!)
      if (e <= s || s >= maxLen) {
        continue
      }
      pushRange(
        dest,
        runStyleIds[r]!,
        new StaticRange({
          startContainer: textNode,
          startOffset: s,
          endContainer: textNode,
          endOffset: e
        })
      )
    }
    return
  }

  let nodeCursor = 0
  for (let r = 0; r < runStarts.length; r += 1) {
    const s = runStarts[r]!
    const e = Math.min(map.totalLength, runEnds[r]!)
    if (e <= s || s >= map.totalLength) {
      continue
    }
    const startPos = locateOffset(map, s, nodeCursor)
    if (!startPos) {
      break
    }
    nodeCursor = startPos.nodeIndex
    const endPos = locateOffset(map, e, nodeCursor)
    if (!endPos) {
      break
    }
    pushRange(
      dest,
      runStyleIds[r]!,
      new StaticRange({
        startContainer: startPos.node,
        startOffset: startPos.localOffset,
        endContainer: endPos.node,
        endOffset: endPos.localOffset
      })
    )
  }
}
