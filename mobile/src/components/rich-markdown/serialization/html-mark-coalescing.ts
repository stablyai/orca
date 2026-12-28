import { isWordAt } from './markdown-emphasis-boundaries'
import { encodeEdge, nonEmpty } from './html-emphasis-delimiter'
import { endsWithUrl } from './markdown-code-span-boundaries'

const PART_PLAIN = 0
const PART_OTHER = 1
const PART_OPEN_DELIM = 2
const PART_CLOSE_DELIM = 3
const PART_CODE = 5
const M_OPEN = 0
const M_CLOSE = 1
const M_LAST = 4

export const isStarDelimiter = (s: string) => s === '*' || s === '**'

/** Whether the mark opening at `openIdx` repeats the delimiter that closed at `closeIdx`. */
function reopensClosedMark(
  parts: string[],
  partKinds: number[],
  closeIdx: number | undefined,
  openIdx: number
): closeIdx is number {
  const delim = parts[openIdx]!
  return (
    partKinds[openIdx] === PART_OPEN_DELIM &&
    (isStarDelimiter(delim) || delim === '~~') &&
    closeIdx !== undefined &&
    partKinds[closeIdx] === PART_CLOSE_DELIM &&
    parts[closeIdx] === delim
  )
}

/** Whether joining would merge backtick code spans or extend a bare URL into prose. */
function joiningChangesParse(
  parts: string[],
  partKinds: number[],
  active: number[],
  beforeClose: number,
  afterOpen: number
): boolean {
  const left = beforeClose !== -1 ? parts[beforeClose]! : ''
  const right = afterOpen !== -1 ? parts[afterOpen]! : ''
  const oneCodePlain =
    (partKinds[beforeClose] === PART_CODE && partKinds[afterOpen] === PART_PLAIN) ||
    (partKinds[beforeClose] === PART_PLAIN &&
      partKinds[afterOpen] === PART_CODE &&
      !endsWithUrl(parts, partKinds, active, active.length - 2))
  const mergesCodeSpans = left.endsWith('`') && right.startsWith('`') && !oneCodePlain
  const extendsBareUrl =
    beforeClose !== -1 &&
    partKinds[beforeClose] === PART_OTHER &&
    /^https?:\/\//i.test(left) &&
    right.length > 0 &&
    !/^\s/.test(right)
  return mergesCodeSpans || extendsBareUrl
}

/** Joining must not turn a literal `!` before a link into an image. */
function escapeBangBeforeLink(
  parts: string[],
  partKinds: number[],
  beforeClose: number,
  afterOpen: number
): void {
  if (beforeClose === -1 || afterOpen === -1 || partKinds[beforeClose] !== PART_PLAIN) {
    return
  }
  const left = parts[beforeClose]!
  if (left.endsWith('!') && parts[afterOpen]!.startsWith('[')) {
    parts[beforeClose] = `${left.slice(0, -1)}&#33;`
  }
}

function joinMarks(
  parts: string[],
  marks: number[],
  markAt: Int32Array,
  closeIdx: number,
  openIdx: number
): void {
  const leftMark = markAt[closeIdx]!
  const rightMark = markAt[openIdx]!
  parts[closeIdx] = parts[openIdx] = ''
  if (leftMark !== -1 && rightMark !== -1) {
    const rightClose = marks[rightMark + M_CLOSE]!
    marks[leftMark + M_CLOSE] = rightClose
    marks[leftMark + M_LAST] = marks[rightMark + M_LAST]!
    markAt[rightClose] = leftMark
    marks[rightMark + M_OPEN] = -1
  }
}

/** Switches a star mark to `_`/`__` when safe, and returns how far literal `_` is encoded. */
function switchMarkToUnderscore(
  parts: string[],
  partKinds: number[],
  openIdx: number,
  closeIdx: number,
  underEncodedEnd: number
): number {
  const afterClose = nonEmpty(parts, closeIdx, 1)
  const wordAfter = afterClose !== -1 && isWordAt(parts[afterClose]!, 0, false)
  if (wordAfter && partKinds[afterClose] !== PART_PLAIN) {
    return underEncodedEnd
  }
  if (wordAfter) {
    parts[afterClose] = encodeEdge(parts[afterClose]!, false)
  }
  for (let j = Math.max(openIdx + 1, underEncodedEnd); j < closeIdx; j++) {
    if (partKinds[j] === PART_PLAIN && parts[j]!.includes('_')) {
      parts[j] = parts[j]!.replace(/_/g, '&#95;')
    }
  }
  parts[openIdx] = parts[closeIdx] = parts[openIdx] === '**' ? '__' : '_'
  return Math.max(closeIdx, underEncodedEnd)
}

/** Coalesces touching identical `*`/`**`/`~~` delimiters across transparent wrappers in O(N). */
export function coalesceTouchingMarks(
  parts: string[],
  partKinds: number[],
  marks: number[],
  markAt: Int32Array
): void {
  const active: number[] = []
  let underEncodedEnd = 0
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) {
      continue
    }
    const closeIdx = active.at(-1)
    if (reopensClosedMark(parts, partKinds, closeIdx, i)) {
      const beforeClose = active.length > 1 ? active.at(-2)! : -1
      const afterOpen = nonEmpty(parts, i, 1)
      if (!joiningChangesParse(parts, partKinds, active, beforeClose, afterOpen)) {
        escapeBangBeforeLink(parts, partKinds, beforeClose, afterOpen)
        joinMarks(parts, marks, markAt, closeIdx, i)
        active.pop()
        continue
      }
      const rightMark = markAt[i]!
      if (rightMark !== -1 && parts[i] !== '~~') {
        const rightClose = marks[rightMark + M_CLOSE]!
        underEncodedEnd = switchMarkToUnderscore(parts, partKinds, i, rightClose, underEncodedEnd)
      }
    }
    active.push(i)
  }
}
