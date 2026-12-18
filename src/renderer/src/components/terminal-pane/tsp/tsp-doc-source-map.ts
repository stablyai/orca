// Maps a `doc`'s rendered text to its Markdown source and back, so selections become source quotes and comment quotes become DOM ranges.

/** Text nodes the chat markdown wraps with their source offset (its word-fade groups, rendered with `fadeFrom={0}`). */
const GROUP_SELECTOR = '[data-word-group]'

export type TspDocTextMap = {
  readonly texts: readonly Text[]
  /** Offset of each text node in the rendered text. */
  readonly starts: readonly number[]
  readonly length: number
  /** Source offset of each rendered char, non-decreasing; a rendered-only char takes the next source offset. */
  readonly sourceAt: Int32Array
  /** 1 where the rendered char is the source char at `sourceAt`. */
  readonly literal: Uint8Array
}

export type TspDocQuote = { readonly quote: string; readonly at: number }

function textsOf(element: Element): Text[] {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      texts.push(node)
    }
  }
  return texts
}

/**
 * Text in word groups whose text is a literal source slice sits at the group's source offset; any other
 * text node (code, link text) is found literally between its neighbours' anchors, else is rendered-only.
 */
export function buildTspDocTextMap(root: Element, source: string): TspDocTextMap {
  const texts = textsOf(root)
  const indexOf = new Map(texts.map((text, index) => [text, index]))
  const starts: number[] = []
  let length = 0
  for (const text of texts) {
    starts.push(length)
    length += text.data.length
  }
  const anchored = new Int32Array(texts.length).fill(-1)
  for (const group of root.querySelectorAll<HTMLElement>(GROUP_SELECTOR)) {
    const start = Number(group.dataset.fadeStart)
    if (!Number.isInteger(start) || !source.startsWith(group.textContent ?? '', start)) {
      continue
    }
    let offset = start
    for (const text of textsOf(group)) {
      const index = indexOf.get(text)
      if (index !== undefined) {
        anchored[index] = offset
      }
      offset += text.data.length
    }
  }
  // A literal match must end before the next anchored text starts.
  const limit = new Int32Array(texts.length)
  let next = source.length
  for (let i = texts.length - 1; i >= 0; i--) {
    limit[i] = next
    if (anchored[i] >= 0) {
      next = Math.min(next, anchored[i])
    }
  }
  const sourceAt = new Int32Array(length)
  const literal = new Uint8Array(length)
  let cursor = 0
  texts.forEach((text, i) => {
    const data = text.data
    let at = anchored[i] >= cursor ? anchored[i] : -1
    if (at < 0 && data.trim()) {
      const found = source.indexOf(data, cursor)
      at = found !== -1 && found + data.length <= limit[i] ? found : -1
    }
    const base = starts[i]
    if (at < 0) {
      sourceAt.fill(cursor, base, base + data.length)
      return
    }
    for (let k = 0; k < data.length; k++) {
      sourceAt[base + k] = at + k
    }
    literal.fill(1, base, base + data.length)
    cursor = at + data.length
  })
  return { texts, starts, length, sourceAt, literal }
}

/** Offset in the rendered text of a DOM boundary point under the mapped root. */
function renderedOffsetOf(map: TspDocTextMap, node: Node, offset: number): number {
  if (node instanceof Text) {
    const index = map.texts.indexOf(node)
    if (index !== -1) {
      return map.starts[index] + Math.min(offset, node.data.length)
    }
  }
  const point = node.ownerDocument?.createRange()
  if (!point) {
    return 0
  }
  point.setStart(node, offset)
  // The first text node at or after the point.
  let low = 0
  let high = map.texts.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (point.comparePoint(map.texts[mid], 0) < 0) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low < map.texts.length ? map.starts[low] : map.length
}

function isSubsequence(needle: string, haystack: string): boolean {
  let at = 0
  for (const char of needle) {
    at = haystack.indexOf(char, at)
    if (at < 0) {
      return false
    }
    at++
  }
  return true
}

/** The source behind rendered `[from, to)`, trimmed of surrounding whitespace; empty when it maps to nothing. */
function sourceSpan(map: TspDocTextMap, source: string, from: number, to: number): TspDocQuote {
  let start = map.sourceAt[from]
  let end = map.sourceAt[to - 1] + map.literal[to - 1]
  while (start < end && /\s/.test(source[start])) {
    start++
  }
  while (end > start && /\s/.test(source[end - 1])) {
    end--
  }
  return { quote: source.slice(start, end), at: start }
}

/**
 * The source quote a selected rendered range shows (`at` its UTF-16 offset in `source`). When the
 * mapped source does not contain what was selected, the first occurrence of the selected text wins.
 */
export function tspDocQuoteForRange(
  root: Element,
  source: string,
  range: Pick<Range, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset' | 'toString'>
): TspDocQuote | undefined {
  const selected = range.toString().trim()
  if (!selected) {
    return undefined
  }
  const map = buildTspDocTextMap(root, source)
  const from = renderedOffsetOf(map, range.startContainer, range.startOffset)
  const to = renderedOffsetOf(map, range.endContainer, range.endOffset)
  const mapped = to > from ? sourceSpan(map, source, from, to) : undefined
  if (
    mapped?.quote &&
    isSubsequence(selected.replace(/\s+/g, ''), mapped.quote.replace(/\s+/g, ''))
  ) {
    return mapped
  }
  // The first occurrence at or after where the mapping pointed, else anywhere.
  const after = source.indexOf(selected, mapped?.at ?? 0)
  const at = after !== -1 ? after : source.indexOf(selected)
  if (at >= 0) {
    return { quote: selected, at }
  }
  return mapped?.quote ? mapped : { quote: selected, at: 0 }
}

/** Source offset of a DOM boundary point under `root` (where a double-click puts the caret). */
export function tspDocSourceOffsetAt(
  root: Element,
  source: string,
  node: Node,
  offset: number
): number {
  const map = buildTspDocTextMap(root, source)
  const rendered = renderedOffsetOf(map, node, offset)
  return rendered < map.length ? map.sourceAt[rendered] : source.length
}

/** First rendered index whose source offset reaches `offset`. */
function renderedIndexAt(map: TspDocTextMap, offset: number): number {
  let low = 0
  let high = map.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (map.sourceAt[mid] < offset) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

function domPoint(map: TspDocTextMap, index: number): { node: Text; offset: number } {
  let low = 0
  let high = map.texts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (map.starts[mid] <= index) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return { node: map.texts[low], offset: index - map.starts[low] }
}

/** The DOM range drawing source `[from, to)`, or undefined when none of it is rendered. */
export function tspDocRangeForSource(
  map: TspDocTextMap,
  from: number,
  to: number
): Range | undefined {
  const start = renderedIndexAt(map, from)
  const end = renderedIndexAt(map, to)
  if (end <= start || map.texts.length === 0) {
    return undefined
  }
  const head = domPoint(map, start)
  const tail = domPoint(map, end - 1)
  const range = head.node.ownerDocument.createRange()
  range.setStart(head.node, head.offset)
  range.setEnd(tail.node, tail.offset + 1)
  return range
}

/** Source offset of a comment's quote: `at` when the quote is there, else its first occurrence; -1 when absent. */
export function resolveTspDocQuoteAt(
  source: string,
  quote: string,
  at: number | undefined
): number {
  if (!quote) {
    return -1
  }
  return at !== undefined && source.startsWith(quote, at) ? at : source.indexOf(quote)
}
