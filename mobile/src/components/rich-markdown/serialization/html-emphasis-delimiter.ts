import { isWordCharAfter, isWordCharBefore } from './markdown-emphasis-boundaries'
import { BARE_URL_LINK_ATTRIBUTE } from './markdown-inline-render'

export const PART_PLAIN = 0
export const PART_OTHER = 1
export const PART_OPEN_DELIM = 2
export const PART_CLOSE_DELIM = 3
export const PART_BREAK = 4

export type EmittedMark = {
  openIdx: number
  closeIdx: number
  kind: 'strong' | 'em' | 'strike'
  preservedUnder: boolean
  blocked: boolean
  firstContentIdx: number
  lastContentIdx: number
}

export function countTrailingBackslashes(value: string): number {
  let run = 0
  while (run < value.length && value.charCodeAt(value.length - 1 - run) === 92 /* \ */) {
    run++
  }
  return run
}

export function trimPartRangeEdges(
  parts: string[],
  start: number,
  end: number,
  breakTag: string | null
): { lead: string; trail: string; firstBodyIdx: number; lastBodyIdx: number } {
  let lead = ''
  let i = start
  while (i < end) {
    const p = parts[i]!
    if (!p) {
      i++
      continue
    }
    let rest = p.trimStart()
    while (breakTag && rest.startsWith(breakTag)) {
      rest = rest.slice(breakTag.length).trimStart()
    }
    if (!rest) {
      lead += p
      parts[i] = ''
      i++
      continue
    }
    if (rest.length < p.length) {
      lead += p.slice(0, p.length - rest.length)
      parts[i] = rest
    }
    break
  }
  if (i >= end) {
    return { lead, trail: '', firstBodyIdx: -1, lastBodyIdx: -1 }
  }
  let trail = ''
  let j = end - 1
  while (j >= i) {
    const p = parts[j]!
    if (!p) {
      j--
      continue
    }
    let rest = p.trimEnd()
    while (breakTag && rest.endsWith(breakTag)) {
      rest = rest.slice(0, -breakTag.length).trimEnd()
    }
    if (!rest) {
      trail = p + trail
      parts[j] = ''
      j--
      continue
    }
    if (rest.length < p.length) {
      trail = p.slice(rest.length) + trail
      parts[j] = rest
    }
    break
  }
  return { lead, trail, firstBodyIdx: i, lastBodyIdx: j }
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

export function textHasUnescapedUnderscore(text: string): boolean {
  for (let i = text.indexOf('_'); i !== -1; i = text.indexOf('_', i + 1)) {
    let bs = 0
    while (i - 1 - bs >= 0 && text.charCodeAt(i - 1 - bs) === 92 /* \ */) {
      bs++
    }
    if (bs % 2 === 0) {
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
    let bs = 0
    while (i - 1 - bs >= 0 && text.charCodeAt(i - 1 - bs) === 92 /* \ */) {
      bs++
    }
    if (bs % 2 === 1) {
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
    const skipUnderLead = i === 0 && skipLeadingUnderWord && isWordCharAfter(text, runEnd)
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

export function advanceEdgeLeft(prev: EdgeState, chunk: string, kind: number): EdgeState {
  if (!chunk) {
    return prev
  }
  if (kind === PART_BREAK) {
    return 0
  }
  let i = chunk.length
  let sawUnder = false
  while (i > 0 && chunk.charCodeAt(i - 1) === 95 /* _ */) {
    sawUnder = true
    i--
  }
  if (i === 0) {
    return prev === 1 || prev === 3 ? 3 : 2
  }
  const word = isWordCharBefore(chunk, i)
  return sawUnder ? (word ? 3 : 2) : word ? 1 : 0
}

export function advanceEdgeRight(next: EdgeState, chunk: string, kind: number): EdgeState {
  if (!chunk) {
    return next
  }
  if (kind === PART_BREAK) {
    return 0
  }
  let i = 0
  let sawUnder = false
  while (i < chunk.length && chunk.charCodeAt(i) === 95 /* _ */) {
    sawUnder = true
    i++
  }
  if (i === chunk.length) {
    return next === 1 || next === 3 ? 3 : 2
  }
  const word = isWordCharAfter(chunk, i)
  return sawUnder ? (word ? 3 : 2) : word ? 1 : 0
}

export function encodeLeadingChar(value: string): string {
  const cp = value.codePointAt(0)!
  const rest = value.slice(cp > 0xffff ? 2 : 1)
  // Encoding a word char puts `;` before an immediately following `_`, so protect that `_` too (`<b>.</b>x_y_`).
  return rest.startsWith('_') ? `&#${cp};&#95;${rest.slice(1)}` : `&#${cp};${rest}`
}

export function encodeTrailingChar(value: string): string {
  const last = value.length - 1
  const low = value.charCodeAt(last)
  let head: string
  let cp: number
  if (low >= 0xdc00 && low <= 0xdfff && last > 0) {
    const high = value.charCodeAt(last - 1)
    if (high >= 0xd800 && high <= 0xdbff) {
      cp = value.codePointAt(last - 1)!
      head = value.slice(0, -2)
    } else {
      cp = low
      head = value.slice(0, -1)
    }
  } else {
    cp = low
    head = value.slice(0, -1)
  }
  return head.endsWith('_') ? `${head.slice(0, -1)}&#95;&#${cp};` : `${head}&#${cp};`
}

export function prevNonEmptyIdx(parts: string[], before: number): number {
  for (let i = before - 1; i >= 0; i--) {
    if (parts[i]) {
      return i
    }
  }
  return -1
}

export function nextNonEmptyIdx(parts: string[], after: number): number {
  for (let i = after + 1; i < parts.length; i++) {
    if (parts[i]) {
      return i
    }
  }
  return -1
}

export function countCharEnd(s: string, ch: string): number {
  const code = ch.charCodeAt(0)
  let n = 0
  while (n < s.length && s.charCodeAt(s.length - 1 - n) === code) {
    n++
  }
  return n
}

export function countCharStart(s: string, ch: string): number {
  const code = ch.charCodeAt(0)
  let n = 0
  while (n < s.length && s.charCodeAt(n) === code) {
    n++
  }
  return n
}

export function hasOddBackslashBefore(s: string, index: number): boolean {
  let bs = 0
  while (index - 1 - bs >= 0 && s.charCodeAt(index - 1 - bs) === 92 /* \ */) {
    bs++
  }
  return bs % 2 === 1
}

function isCollapsibleText(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE && /^[ \t\r\n]*$/.test(node.textContent ?? '')
}

function lastRenderedLeaf(node: Node): Node | null {
  for (let child = node.lastChild; child; child = child.previousSibling) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (!isCollapsibleText(child)) {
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

export function endsWithLineBreak(node: Node): boolean {
  const leaf =
    node instanceof Element && node.tagName.toLowerCase() === 'br' ? node : lastRenderedLeaf(node)
  return leaf instanceof Element && leaf.tagName.toLowerCase() === 'br'
}
