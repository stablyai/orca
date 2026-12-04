import { isWordAt } from './markdown-emphasis-boundaries'
import { BARE_URL_LINK_ATTRIBUTE } from './markdown-inline-render'

export const PART_PLAIN = 0
export const PART_OTHER = 1
export const PART_OPEN_DELIM = 2
export const PART_CLOSE_DELIM = 3
export const PART_BREAK = 4

// Flat 5-slot mark record: [openIdx, closeIdx, flags, firstContentIdx, lastContentIdx].
export const MARK_STRIDE = 5
export const M_OPEN = 0
export const M_CLOSE = 1
export const M_FLAGS = 2
export const M_FIRST = 3
export const M_LAST = 4
export const M_STRONG = 1
export const M_PRESERVED = 2
export const M_BLOCKED = 4

export function countEdgeChar(s: string, code: number, fromEnd: boolean): number {
  let n = 0
  const len = s.length
  while (n < len && s.charCodeAt(fromEnd ? len - 1 - n : n) === code) {
    n++
  }
  return n
}

// Returns [lead, trail, firstBodyIdx, lastBodyIdx].
export function trimPartRangeEdges(
  parts: string[],
  start: number,
  end: number,
  breakTag: string | null
): [string, string, number, number] {
  const trimSide = (from: number, limit: number, step: 1 | -1): [string, number] => {
    let acc = ''
    let i = from
    while (step > 0 ? i < limit : i >= limit) {
      const p = parts[i]!
      if (!p) {
        i += step
        continue
      }
      let r = step > 0 ? p.trimStart() : p.trimEnd()
      while (breakTag && (step > 0 ? r.startsWith(breakTag) : r.endsWith(breakTag))) {
        r = step > 0 ? r.slice(breakTag.length).trimStart() : r.slice(0, -breakTag.length).trimEnd()
      }
      if (!r) {
        acc = step > 0 ? acc + p : p + acc
        parts[i] = ''
        i += step
        continue
      }
      if (r.length < p.length) {
        acc = step > 0 ? acc + p.slice(0, p.length - r.length) : p.slice(r.length) + acc
        parts[i] = r
      }
      break
    }
    return [acc, i]
  }
  const [lead, i] = trimSide(start, end, 1)
  if (i >= end) {
    return [lead, '', -1, -1]
  }
  const [trail, j] = trimSide(end - 1, i, -1)
  return [lead, trail, i, j]
}

export function isBareUrlAnchor(node: Element, label?: string): boolean {
  if (node.tagName.toLowerCase() !== 'a' || node.childElementCount !== 0) {
    return false
  }
  const href = node.getAttribute('href') ?? ''
  if (node.getAttribute(BARE_URL_LINK_ATTRIBUTE) !== href) {
    return false
  }
  const value = label ?? (node.textContent ?? '').replace(/\u00a0/g, ' ')
  return /^https?:\/\/[^\s<]+$/.test(value)
}

export function hasOddBackslashBefore(s: string, index: number): boolean {
  let bs = 0
  while (index - 1 - bs >= 0 && s.charCodeAt(index - 1 - bs) === 92 /* \ */) {
    bs++
  }
  return bs % 2 === 1
}

export function textHasUnescapedUnderscore(text: string): boolean {
  for (let i = text.indexOf('_'); i !== -1; i = text.indexOf('_', i + 1)) {
    if (!hasOddBackslashBefore(text, i)) {
      return true
    }
  }
  return false
}

// Encode unescaped `*` runs inside a star mark that could close the mark or pair inside it.
export function encodeConflictingStars(
  text: string,
  skipSameCloseLen: 0 | 1 | 2 = 0,
  skipLeadingUnderWord = false
): string {
  if (!text.includes('*')) {
    return text
  }
  let out = ''
  let last = 0
  for (let i = text.indexOf('*'); i !== -1; i = text.indexOf('*', i + 1)) {
    if (hasOddBackslashBefore(text, i)) {
      continue
    }
    let runEnd = i + 1
    while (runEnd < text.length && text.charCodeAt(runEnd) === 42 /* * */) {
      runEnd++
    }
    const runLen = runEnd - i
    const prevSpace = i > 0 && /\s/.test(text[i - 1]!)
    const nextSpace = runEnd < text.length && /\s/.test(text[runEnd]!)
    const skipSameClose = i === 0 && skipSameCloseLen !== 0 && runLen === skipSameCloseLen
    const skipUnderLead = i === 0 && skipLeadingUnderWord && isWordAt(text, runEnd, false)
    if (!skipSameClose && !skipUnderLead && !(prevSpace && nextSpace)) {
      out += text.slice(last, i)
      out += '&#42;'.repeat(runLen)
      last = runEnd
    }
    i = runEnd - 1
  }
  return last === 0 ? text : out + text.slice(last)
}

// Edge state across emitted chunks: 0=none, 1=word, 2=underscore-run, 3=word+underscore-run.
export type EdgeState = 0 | 1 | 2 | 3

export function advanceEdge(
  prev: EdgeState,
  chunk: string,
  kind: number,
  fromEnd: boolean
): EdgeState {
  if (!chunk) {
    return prev
  }
  if (kind === PART_BREAK) {
    return 0
  }
  const under = countEdgeChar(chunk, 95 /* _ */, fromEnd)
  if (under === chunk.length) {
    return prev === 1 || prev === 3 ? 3 : 2
  }
  const word = isWordAt(chunk, fromEnd ? chunk.length - under : under, fromEnd)
  return under > 0 ? (word ? 3 : 2) : word ? 1 : 0
}

// Encoding a word char places `;` beside adjacent `_` runs, so protect every touching `_` (`<b>.</b>x__y__`).
export function encodeEdgeChar(value: string, trailing: boolean): string {
  if (!trailing) {
    const cp = value.codePointAt(0)!
    const rest = value.slice(cp > 0xffff ? 2 : 1)
    const u = countEdgeChar(rest, 95 /* _ */, false)
    return `&#${cp};${u > 0 ? '&#95;'.repeat(u) + rest.slice(u) : rest}`
  }
  const last = value.length - 1
  const low = value.charCodeAt(last)
  const isPair =
    low >= 0xdc00 &&
    low <= 0xdfff &&
    last > 0 &&
    value.charCodeAt(last - 1) >= 0xd800 &&
    value.charCodeAt(last - 1) <= 0xdbff
  const cp = isPair ? value.codePointAt(last - 1)! : low
  const head = value.slice(0, isPair ? -2 : -1)
  const u = countEdgeChar(head, 95 /* _ */, true)
  return `${u > 0 ? head.slice(0, head.length - u) + '&#95;'.repeat(u) : head}&#${cp};`
}

export function findNonEmpty(parts: string[], start: number, step: -1 | 1): number {
  for (let i = start + step; i >= 0 && i < parts.length; i += step) {
    if (parts[i]) {
      return i
    }
  }
  return -1
}

function lastRenderedLeaf(node: Node): Node | null {
  for (let child = node.lastChild; child; child = child.previousSibling) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (!/^[ \t\r\n]*$/.test(child.textContent ?? '')) {
        return child
      }
      continue
    }
    if (!(child instanceof Element)) {
      continue
    }
    const tag = child.tagName.toLowerCase()
    if (tag === 'br' || tag === 'img') {
      return child
    }
    if (tag === 'label' || tag === 'ul' || tag === 'ol') {
      continue
    }
    const leaf = lastRenderedLeaf(child)
    if (leaf) {
      return leaf
    }
  }
  return null
}

export function resolvePreservedUnderMarks(
  parts: string[],
  partKinds: number[],
  marks: number[],
  markAt: Int32Array
): void {
  const n = parts.length
  const sweep = (fromEnd: boolean) => {
    let edge: EdgeState = 0
    const delimKind = fromEnd ? PART_CLOSE_DELIM : PART_OPEN_DELIM
    for (let i = fromEnd ? n - 1 : 0; fromEnd ? i >= 0 : i < n; i += fromEnd ? -1 : 1) {
      const b = markAt[i]!
      if (b !== -1 && partKinds[i] === delimKind) {
        let f = marks[b + M_FLAGS]!
        if ((f & M_PRESERVED) !== 0) {
          if (edge === 1 || edge === 3) {
            marks[b + M_FLAGS] = f |= M_BLOCKED
          }
          if ((f & M_BLOCKED) !== 0) {
            const d = (f & M_STRONG) !== 0 ? '**' : '*'
            parts[marks[b + M_OPEN]!] = parts[marks[b + M_CLOSE]!] = d
          }
        }
      }
      edge = advanceEdge(edge, parts[i]!, partKinds[i]!, !fromEnd)
    }
  }
  sweep(false)
  sweep(true)
  let blockedDepth = 0
  for (let i = 0; i < n; i++) {
    const b = markAt[i]!
    const kind = partKinds[i]!
    if (b !== -1 && (kind === PART_OPEN_DELIM || kind === PART_CLOSE_DELIM)) {
      const f = marks[b + M_FLAGS]!
      if ((f & M_PRESERVED) !== 0 && (f & M_BLOCKED) !== 0) {
        blockedDepth += kind === PART_OPEN_DELIM ? 1 : -1
      }
    } else if (blockedDepth > 0 && kind === PART_PLAIN && parts[i]!.includes('*')) {
      parts[i] = encodeConflictingStars(parts[i]!)
    }
  }
}

export function endsWithLineBreak(node: Node): boolean {
  const leaf =
    node instanceof Element && node.tagName.toLowerCase() === 'br' ? node : lastRenderedLeaf(node)
  return leaf instanceof Element && leaf.tagName.toLowerCase() === 'br'
}
