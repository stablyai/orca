import {
  getMarkdownCodeStyleSpec,
  supportsMarkdownCodeCssHighlights,
  type HighlightedMarkdownCodeIndex
} from './markdown-code-highlight'

const HIGHLIGHT_NAME_PREFIX = 'orca-code-hl-'
const STYLE_ELEMENT_ATTR = 'data-orca-code-highlights'
// Keep syntax highlights below search match highlights (priority 0) and native selection.
const SYNTAX_HIGHLIGHT_PRIORITY = -1
export const CODE_VIEWPORT_OVERSCAN_PX = 400
const FULL_BLOCK_MAX_LINES = 200
const LINE_WINDOW_OVERSCAN = 60
const LINE_WINDOW_HYSTERESIS = 16
const MAX_VISIBLE_RANGES_PER_BLOCK = 6_000

const injectedStyleIds = new Set<number>()
let styleSheetEl: HTMLStyleElement | null = null
const ownerRanges = new Map<symbol, Map<number, StaticRange[]>>()
const highlightsByStyle = new Map<number, Highlight>()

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
  // Scope to code-bearing containers: Electron inherits from the container (native-shell), web needs
  // scoped descendants (web-shell), avoiding global ::highlight() style overhead (#60182, #69300).
  const css = [
    `:where(html.native-shell) .rich-markdown-editor::highlight(${name}),:where(html.native-shell) .markdown-light::highlight(${name}){color:${lightColor};}`,
    `:where(html.native-shell.dark) .rich-markdown-editor::highlight(${name}),:where(html.native-shell) .markdown-dark::highlight(${name}){color:${darkColor};}`,
    `:where(html.web-shell) .rich-markdown-editor ::highlight(${name}),:where(html.web-shell) .markdown-light ::highlight(${name}){color:${lightColor};}`,
    `:where(html.web-shell.dark) .rich-markdown-editor ::highlight(${name}),:where(html.web-shell) .markdown-dark ::highlight(${name}){color:${darkColor};}`
  ].join('\n')
  styleSheetEl.appendChild(document.createTextNode(`${css}\n`))
  injectedStyleIds.add(styleId)
}

function updateHighlightBucket(
  styleId: number,
  prevRanges: StaticRange[] | undefined,
  nextRanges: StaticRange[] | undefined
): void {
  if (
    typeof CSS === 'undefined' ||
    !('highlights' in CSS) ||
    !CSS.highlights ||
    prevRanges === nextRanges
  ) {
    return
  }
  const name = `${HIGHLIGHT_NAME_PREFIX}${styleId}`
  let highlight = highlightsByStyle.get(styleId)
  if (prevRanges && highlight) {
    for (let i = 0; i < prevRanges.length; i += 1) {
      highlight.delete(prevRanges[i]!)
    }
  }
  if (nextRanges && nextRanges.length > 0 && supportsMarkdownCodeCssHighlights()) {
    if (!highlight) {
      highlight = new Highlight()
      highlight.priority = SYNTAX_HIGHLIGHT_PRIORITY
      highlightsByStyle.set(styleId, highlight)
    }
    for (let i = 0; i < nextRanges.length; i += 1) {
      highlight.add(nextRanges[i]!)
    }
    ensureStyleRule(styleId)
    if (CSS.highlights.get(name) !== highlight) {
      CSS.highlights.set(name, highlight)
    }
  } else if (highlight && highlight.size === 0) {
    highlightsByStyle.delete(styleId)
    CSS.highlights.delete(name)
  }
}

export function setOwnerCodeHighlightRanges(owner: symbol, next: Map<number, StaticRange[]>): void {
  const prev = ownerRanges.get(owner)
  if (next.size === 0 && (!prev || prev.size === 0)) {
    return
  }
  if (next.size === 0) {
    ownerRanges.delete(owner)
  } else {
    ownerRanges.set(owner, next)
  }
  if (prev) {
    for (const [id, prevRanges] of prev) {
      updateHighlightBucket(id, prevRanges, next.get(id))
    }
  }
  for (const [id, nextRanges] of next) {
    if (!prev || !prev.has(id)) {
      updateHighlightBucket(id, undefined, nextRanges)
    }
  }
}

export function clearOwnerCodeHighlightRanges(owner: symbol): void {
  const prev = ownerRanges.get(owner)
  if (!prev) {
    return
  }
  ownerRanges.delete(owner)
  for (const [id, prevRanges] of prev) {
    updateHighlightBucket(id, prevRanges, undefined)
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

let sharedProbeRange: Range | null = null

function getProbeRange(): Range {
  sharedProbeRange ??= document.createRange()
  return sharedProbeRange
}

function measureLineRect(
  map: TextRunMap,
  index: HighlightedMarkdownCodeIndex,
  blockRect: DOMRect,
  lineIndex: number
): { top: number; bottom: number } {
  const { lineCount, lineStarts } = index
  const lineHeightFallback = blockRect.height / Math.max(1, lineCount)
  const probe = getProbeRange()
  for (let delta = 0; delta <= 6 && lineIndex + delta < lineCount; delta += 1) {
    const candidate = lineIndex + delta
    const lineStart = lineStarts[candidate]!
    const nextStart = candidate + 1 < lineCount ? lineStarts[candidate + 1]! : map.totalLength
    if (lineStart >= map.totalLength) {
      break
    }
    const probeEnd = Math.min(map.totalLength, Math.min(nextStart, lineStart + 1))
    if (probeEnd <= lineStart) {
      continue
    }
    const startPos = locateOffset(map, lineStart, 0)
    const endPos = startPos ? locateOffset(map, probeEnd, startPos.nodeIndex) : null
    if (!startPos || !endPos) {
      continue
    }
    probe.setStart(startPos.node, startPos.localOffset)
    probe.setEnd(endPos.node, endPos.localOffset)
    const rect = probe.getBoundingClientRect()
    if (rect.height > 0 || rect.top !== 0 || rect.bottom !== 0) {
      if (delta === 0) {
        return { top: rect.top, bottom: rect.bottom }
      }
      const shiftedTop = rect.top - delta * lineHeightFallback
      return { top: shiftedTop, bottom: shiftedTop + lineHeightFallback }
    }
  }
  const approxTop = blockRect.top + lineIndex * lineHeightFallback
  return { top: approxTop, bottom: approxTop + lineHeightFallback }
}

function findVisibleLineBounds(
  map: TextRunMap,
  index: HighlightedMarkdownCodeIndex,
  blockRect: DOMRect,
  viewTop: number,
  viewBottom: number
): { visibleStart: number; visibleEnd: number } {
  const { lineCount, lineRunOffsets } = index
  if (
    lineRunOffsets[lineCount]! <= MAX_VISIBLE_RANGES_PER_BLOCK &&
    (lineCount <= FULL_BLOCK_MAX_LINES ||
      (blockRect.top >= viewTop - CODE_VIEWPORT_OVERSCAN_PX &&
        blockRect.bottom <= viewBottom + CODE_VIEWPORT_OVERSCAN_PX))
  ) {
    return { visibleStart: 0, visibleEnd: lineCount }
  }

  let lo = 0
  let hi = lineCount - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (measureLineRect(map, index, blockRect, mid).bottom < viewTop) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  const visibleStart = lo

  lo = visibleStart
  hi = lineCount
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (measureLineRect(map, index, blockRect, mid).top <= viewBottom) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return { visibleStart, visibleEnd: Math.max(visibleStart + 1, lo) }
}

function pushRange(buckets: Map<number, StaticRange[]>, styleId: number, range: StaticRange): void {
  let bucket = buckets.get(styleId)
  if (!bucket) {
    bucket = []
    buckets.set(styleId, bucket)
  }
  bucket.push(range)
}

function buildRangesForWindow(
  map: TextRunMap,
  index: HighlightedMarkdownCodeIndex,
  startLine: number,
  endLine: number
): Map<number, StaticRange[]> {
  const result = new Map<number, StaticRange[]>()
  if (map.totalLength === 0 || startLine >= endLine) {
    return result
  }
  const firstRun = index.lineRunOffsets[startLine]!
  const lastRun = Math.min(index.lineRunOffsets[endLine]!, firstRun + MAX_VISIBLE_RANGES_PER_BLOCK)
  const { runStarts, runEnds, runStyleIds } = index

  if (map.singleNode) {
    const textNode = map.singleNode
    const maxLen = map.totalLength
    for (let r = firstRun; r < lastRun; r += 1) {
      const s = runStarts[r]!
      const e = Math.min(maxLen, runEnds[r]!)
      if (e <= s || s >= maxLen) {
        continue
      }
      pushRange(
        result,
        runStyleIds[r]!,
        new StaticRange({
          startContainer: textNode,
          startOffset: s,
          endContainer: textNode,
          endOffset: e
        })
      )
    }
    return result
  }

  let nodeCursor = 0
  for (let r = firstRun; r < lastRun; r += 1) {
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
      result,
      runStyleIds[r]!,
      new StaticRange({
        startContainer: startPos.node,
        startOffset: startPos.localOffset,
        endContainer: endPos.node,
        endOffset: endPos.localOffset
      })
    )
  }
  return result
}

function textNodesMatch(
  cachedNodes: readonly Text[],
  cachedEnds: readonly number[],
  current: TextRunMap
): boolean {
  if (cachedNodes.length !== current.nodes.length) {
    return false
  }
  for (let i = 0; i < cachedNodes.length; i += 1) {
    if (cachedNodes[i] !== current.nodes[i] || cachedEnds[i] !== current.ends[i]) {
      return false
    }
  }
  return true
}

export type CachedCodeBlockWindow = {
  language: string
  code: string
  index: HighlightedMarkdownCodeIndex
  textNodes: readonly Text[]
  textNodeEnds: readonly number[]
  startLine: number
  endLine: number
  ranges: Map<number, StaticRange[]>
}

function clampWindowToRunBudget(
  lineRunOffsets: Int32Array,
  visibleStart: number,
  visibleEnd: number,
  desiredStart: number,
  desiredEnd: number
): { startLine: number; endLine: number } {
  if (lineRunOffsets[desiredEnd]! - lineRunOffsets[desiredStart]! <= MAX_VISIBLE_RANGES_PER_BLOCK) {
    return { startLine: desiredStart, endLine: desiredEnd }
  }
  // Prioritize visible lines first so offscreen overscan never starves visible syntax colors.
  let startLine = visibleStart
  let endLine = visibleStart
  while (
    endLine < visibleEnd &&
    lineRunOffsets[endLine + 1]! - lineRunOffsets[startLine]! <= MAX_VISIBLE_RANGES_PER_BLOCK
  ) {
    endLine += 1
  }
  if (endLine === startLine && startLine < visibleEnd) {
    return { startLine, endLine: startLine + 1 }
  }
  let grew = true
  while (grew) {
    grew = false
    if (
      endLine < desiredEnd &&
      lineRunOffsets[endLine + 1]! - lineRunOffsets[startLine]! <= MAX_VISIBLE_RANGES_PER_BLOCK
    ) {
      endLine += 1
      grew = true
    }
    if (
      startLine > desiredStart &&
      lineRunOffsets[endLine]! - lineRunOffsets[startLine - 1]! <= MAX_VISIBLE_RANGES_PER_BLOCK
    ) {
      startLine -= 1
      grew = true
    }
  }
  return { startLine, endLine }
}

export function resolveVisibleCodeBlockWindow({
  element,
  language,
  code,
  index,
  rect,
  viewTop,
  viewBottom,
  cached,
  sameSource
}: {
  element: HTMLElement
  language: string
  code: string
  index: HighlightedMarkdownCodeIndex
  rect: DOMRect
  viewTop: number
  viewBottom: number
  cached: CachedCodeBlockWindow | undefined
  sameSource: boolean
}): { entry: CachedCodeBlockWindow; reused: boolean } {
  const textMap = buildTextRunMap(element)
  const { visibleStart, visibleEnd } = findVisibleLineBounds(
    textMap,
    index,
    rect,
    viewTop,
    viewBottom
  )

  const canReuseRanges =
    sameSource &&
    cached !== undefined &&
    textNodesMatch(cached.textNodes, cached.textNodeEnds, textMap)
  if (canReuseRanges) {
    const coveredStart = Math.max(0, visibleStart - LINE_WINDOW_HYSTERESIS)
    const coveredEnd = Math.min(index.lineCount, visibleEnd + LINE_WINDOW_HYSTERESIS)
    if (cached.startLine <= coveredStart && cached.endLine >= coveredEnd) {
      return { entry: cached, reused: true }
    }
  }

  const canHighlightWholeBlock =
    index.lineCount <= FULL_BLOCK_MAX_LINES &&
    index.lineRunOffsets[index.lineCount]! <= MAX_VISIBLE_RANGES_PER_BLOCK
  const desiredStart = canHighlightWholeBlock ? 0 : Math.max(0, visibleStart - LINE_WINDOW_OVERSCAN)
  const desiredEnd = canHighlightWholeBlock
    ? index.lineCount
    : Math.min(index.lineCount, visibleEnd + LINE_WINDOW_OVERSCAN)
  const { startLine, endLine } = clampWindowToRunBudget(
    index.lineRunOffsets,
    visibleStart,
    visibleEnd,
    desiredStart,
    desiredEnd
  )
  if (canReuseRanges && cached.startLine === startLine && cached.endLine === endLine) {
    return { entry: cached, reused: true }
  }
  return {
    reused: false,
    entry: {
      language,
      code,
      index,
      textNodes: textMap.nodes,
      textNodeEnds: textMap.ends,
      startLine,
      endLine,
      ranges: buildRangesForWindow(textMap, index, startLine, endLine)
    }
  }
}
