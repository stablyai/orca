import { isWordAt } from './markdown-emphasis-boundaries'
import { BARE_URL_LINK_ATTRIBUTE } from './markdown-inline-render'

const PART_PLAIN = 0
const PART_OPEN_DELIM = 2
const PART_CLOSE_DELIM = 3
const PART_BREAK = 4
const M_OPEN = 0
const M_CLOSE = 1
const M_FLAGS = 2
const M_STRONG = 1
const M_PRESERVED = 2
const M_BLOCKED = 4

export function countEdgeChar(s: string, code: number, fromEnd: boolean): number {
  let n = 0
  const len = s.length
  while (s.charCodeAt(fromEnd ? len - 1 - n : n) === code) {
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
  const bLen = breakTag ? breakTag.length : 0
  let lead = ''
  let i = start
  for (; i < end; i++) {
    const p = parts[i]!
    if (!p) {
      continue
    }
    let r = p.trimStart()
    while (bLen && r.startsWith(breakTag!)) {
      r = r.slice(bLen).trimStart()
    }
    if (!r) {
      lead += p
      parts[i] = ''
      continue
    }
    if (r.length < p.length) {
      lead += p.slice(0, p.length - r.length)
      parts[i] = r
    }
    break
  }
  if (i >= end) {
    return [lead, '', -1, -1]
  }
  let trail = ''
  let j = end - 1
  for (; j >= i; j--) {
    const p = parts[j]!
    if (!p) {
      continue
    }
    let r = p.trimEnd()
    while (bLen && r.endsWith(breakTag!)) {
      r = r.slice(0, -bLen).trimEnd()
    }
    if (!r) {
      trail = p + trail
      parts[j] = ''
      continue
    }
    if (r.length < p.length) {
      trail = p.slice(r.length) + trail
      parts[j] = r
    }
    break
  }
  return [lead, trail, i, j]
}

export function isBareUrlAnchor(node: Element, label?: string): boolean {
  const href = node.getAttribute('href') ?? ''
  return (
    node.tagName.toLowerCase() === 'a' &&
    node.childElementCount === 0 &&
    node.getAttribute(BARE_URL_LINK_ATTRIBUTE) === href &&
    /^https?:\/\/[^\s<]+$/.test(label ?? (node.textContent ?? '').replace(/\u00a0/g, ' '))
  )
}

export function hasOddBackslashBefore(s: string, index: number): boolean {
  let bs = 0
  while (s.charCodeAt(index - 1 - bs) === 92 /* \ */) {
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
    while (text.charCodeAt(runEnd) === 42 /* * */) {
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
  const idx = trailing ? value.length - 1 : 0
  const low = value.charCodeAt(idx)
  const isTrailPair =
    trailing &&
    low >= 0xdc00 &&
    low <= 0xdfff &&
    idx > 0 &&
    value.charCodeAt(idx - 1) >= 0xd800 &&
    value.charCodeAt(idx - 1) <= 0xdbff
  const cp = trailing ? (isTrailPair ? value.codePointAt(idx - 1)! : low) : value.codePointAt(0)!
  const rest = trailing ? value.slice(0, isTrailPair ? -2 : -1) : value.slice(cp > 0xffff ? 2 : 1)
  const u = countEdgeChar(rest, 95 /* _ */, trailing)
  const ent = u > 0 ? '&#95;'.repeat(u) : ''
  return trailing
    ? `${rest.slice(0, rest.length - u)}${ent}&#${cp};`
    : `&#${cp};${ent}${rest.slice(u)}`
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
      if (/\S/.test(child.textContent ?? '')) {
        return child
      }
    } else if (child instanceof Element) {
      const tag = child.tagName.toLowerCase()
      if (tag === 'br' || tag === 'img') {
        return child
      }
      if (tag !== 'label' && tag !== 'ul' && tag !== 'ol') {
        const leaf = lastRenderedLeaf(child)
        if (leaf) {
          return leaf
        }
      }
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

// Returns trailing backslash count scanning backward through `parts` from `last` down to `first`.
function trailingBsInRange(parts: string[], first: number, last: number): [number, boolean] {
  let run = 0
  for (let i = last; i >= first; i--) {
    const p = parts[i]!
    if (!p) {
      continue
    }
    const r = countEdgeChar(p, 92 /* \ */, true)
    run += r
    if (r < p.length) {
      return [run, false]
    }
  }
  return [run, true]
}

export function hasOddTrailingBackslashFrom(
  parts: string[],
  from: number,
  priorOdd: boolean
): boolean {
  const [run, reached] = trailingBsInRange(parts, from, parts.length - 1)
  return (run + (reached && priorOdd ? 1 : 0)) % 2 === 1
}

export function escapeTrailingMarkBackslash(parts: string[], first: number, last: number): void {
  if (trailingBsInRange(parts, first, last)[0] % 2 === 1) {
    parts[last] = `${parts[last]!.slice(0, -1)}&#92;`
  }
}

export function endsWithLineBreak(node: Node): boolean {
  const leaf =
    node instanceof Element && node.tagName.toLowerCase() === 'br' ? node : lastRenderedLeaf(node)
  return leaf instanceof Element && leaf.tagName.toLowerCase() === 'br'
}
