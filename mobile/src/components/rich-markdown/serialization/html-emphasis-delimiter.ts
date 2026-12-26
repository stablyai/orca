import { isWordAt } from './markdown-emphasis-boundaries'
import { bareUrlLinkEnd } from './markdown-inline-scanners'
import {
  BARE_URL_LINK_ATTRIBUTE,
  SOURCE_BREAK_ATTRIBUTE,
  WRAP_INDENT_ATTRIBUTE
} from './markdown-inline-render'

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

export function edgeRun(s: string, code: number, fromEnd: boolean): number {
  let n = 0
  const len = s.length
  while (s.charCodeAt(fromEnd ? len - 1 - n : n) === code) {
    n++
  }
  return n
}

// Returns [lead, trail, firstBodyIdx, lastBodyIdx].
export function trimEdges(
  parts: string[],
  start: number,
  end: number,
  breakTag: string | null
): [string, string, number, number] {
  const bLen = breakTag ? breakTag.length : 0
  const trimEdge = (fromEnd: boolean, limit: number): [string, number] => {
    let out = ''
    let idx = fromEnd ? end - 1 : start
    const step = fromEnd ? -1 : 1
    for (; fromEnd ? idx >= limit : idx < limit; idx += step) {
      const p = parts[idx]!
      if (!p) {
        continue
      }
      let r = fromEnd ? p.trimEnd() : p.trimStart()
      while (bLen && (fromEnd ? r.endsWith(breakTag!) : r.startsWith(breakTag!))) {
        r = fromEnd ? r.slice(0, -bLen).trimEnd() : r.slice(bLen).trimStart()
      }
      if (!r) {
        out = fromEnd ? p + out : out + p
        parts[idx] = ''
        continue
      }
      if (r.length < p.length) {
        out = fromEnd ? p.slice(r.length) + out : out + p.slice(0, p.length - r.length)
        parts[idx] = r
      }
      break
    }
    return [out, idx]
  }
  const [lead, i] = trimEdge(false, end)
  if (i >= end) {
    return [lead, '', -1, -1]
  }
  const [trail, j] = trimEdge(true, i)
  return [lead, trail, i, j]
}

export function isBareUrl(node: Element): boolean {
  const href = node.getAttribute('href') ?? ''
  return (
    node.childElementCount === 0 &&
    node.getAttribute(BARE_URL_LINK_ATTRIBUTE) === href &&
    /^https?:\/\/[^\s<]+$/.test((node.textContent ?? '').replace(/\u00a0/g, ' '))
  )
}

/** The address a bare URL opens: as the reader ended it, or once its text is edited, up to where the reader would. */
export function bareUrlLink(node: Element): string {
  const url = (node.textContent ?? '').replace(/\u00a0/g, ' ')
  const exact =
    url === node.getAttribute(BARE_URL_LINK_ATTRIBUTE) ||
    (node.previousSibling?.textContent?.endsWith('<') &&
      node.nextSibling?.nodeValue?.startsWith('>'))
  return exact ? url : url.slice(0, bareUrlLinkEnd(url))
}

export function oddBsAt(s: string, index: number): boolean {
  let bs = 0
  while (s.charCodeAt(index - 1 - bs) === 92 /* \ */) {
    bs++
  }
  return bs % 2 === 1
}

export function hasRawUnder(text: string): boolean {
  for (let i = text.indexOf('_'); i !== -1; i = text.indexOf('_', i + 1)) {
    if (!oddBsAt(text, i)) {
      return true
    }
  }
  return false
}

// Encode unescaped `*` runs inside a star mark that could close the mark or pair inside it.
export function encodeStars(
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
    if (oddBsAt(text, i)) {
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
type EdgeState = 0 | 1 | 2 | 3

function advanceEdge(prev: EdgeState, chunk: string, kind: number, fromEnd: boolean): EdgeState {
  if (!chunk) {
    return prev
  }
  if (kind === PART_BREAK) {
    return 0
  }
  const under = edgeRun(chunk, 95 /* _ */, fromEnd)
  if (under === chunk.length) {
    return prev === 1 || prev === 3 ? 3 : 2
  }
  const word = isWordAt(chunk, fromEnd ? chunk.length - under : under, fromEnd)
  return under > 0 ? (word ? 3 : 2) : word ? 1 : 0
}

// Encoding a word char places `;` beside adjacent `_` runs, so protect every touching `_` (`<b>.</b>x__y__`).
export function encodeEdge(value: string, trailing: boolean): string {
  const idx = trailing ? value.length - 1 : 0
  const low = value.charCodeAt(idx)
  const isTrailPair =
    trailing && (low & 0xfc00) === 0xdc00 && (value.charCodeAt(idx - 1) & 0xfc00) === 0xd800
  const cp = trailing ? (isTrailPair ? value.codePointAt(idx - 1)! : low) : value.codePointAt(0)!
  const rest = trailing ? value.slice(0, isTrailPair ? -2 : -1) : value.slice(cp > 0xffff ? 2 : 1)
  const u = edgeRun(rest, 95 /* _ */, trailing)
  const ent = u > 0 ? '&#95;'.repeat(u) : ''
  return trailing
    ? `${rest.slice(0, rest.length - u)}${ent}&#${cp};`
    : `&#${cp};${ent}${rest.slice(u)}`
}

export function nonEmpty(parts: string[], start: number, step: -1 | 1): number {
  for (let i = start + step; i >= 0 && i < parts.length; i += step) {
    if (parts[i]) {
      return i
    }
  }
  return -1
}

function lastRenderedLeaf(nodes: ArrayLike<Node>): Node | null {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const child = nodes[index]
    if (child?.nodeType === Node.TEXT_NODE) {
      if (/\S/.test(child.textContent ?? '')) {
        return child
      }
    } else if (child instanceof Element) {
      const tag = child.tagName.toLowerCase()
      if (tag === 'br' || tag === 'img') {
        return child
      }
      if (tag !== 'label' && tag !== 'ul' && tag !== 'ol') {
        const leaf = lastRenderedLeaf(child.childNodes)
        if (leaf) {
          return leaf
        }
      }
    }
  }
  return null
}

export function resolveUnder(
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
      parts[i] = encodeStars(parts[i]!)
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
    const r = edgeRun(p, 92 /* \ */, true)
    run += r
    if (r < p.length) {
      return [run, false]
    }
  }
  return [run, true]
}

export function oddTrailBs(parts: string[], from: number, priorOdd: boolean): boolean {
  const [run, reached] = trailingBsInRange(parts, from, parts.length - 1)
  return (run + (reached && priorOdd ? 1 : 0)) % 2 === 1
}

export function escapeTrailBs(parts: string[], first: number, last: number): void {
  if (trailingBsInRange(parts, first, last)[0] % 2 === 1) {
    parts[last] = `${parts[last]!.slice(0, -1)}&#92;`
  }
}

const isBr = (node: Node | null) => node instanceof Element && node.tagName.toLowerCase() === 'br'

/** Whether a line break is where the source wrapped a list item, rather than one typed here. */
export const isWrapBreak = (node: Node | null) =>
  node instanceof Element && node.hasAttribute(WRAP_INDENT_ATTRIBUTE)

export function endsBreak(node: Node): boolean {
  const leaf = isBr(node) ? node : lastRenderedLeaf(node.childNodes)
  return isBr(leaf) && !isWrapBreak(leaf)
}

/** Whether these nodes end in a `<br>` tag from the source, so it is not the browser's caret placeholder. */
export function endsSourceBreak(nodes: Iterable<Node>): boolean {
  const leaf = lastRenderedLeaf(Array.from(nodes))
  return leaf instanceof Element && leaf.hasAttribute(SOURCE_BREAK_ATTRIBUTE)
}
