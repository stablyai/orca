import { isPunctAt, isWordAt } from './markdown-emphasis-boundaries'
import { edgeRun, encodeEdge, nonEmpty, oddBsAt, resolveUnder } from './html-emphasis-delimiter'
import { explicitLink, protectUrl } from './html-inline-elements'
import { coalesceTouchingMarks, isStarDelimiter } from './html-mark-coalescing'
import { computeUrlEnds, hasPlainUrl } from './markdown-inline-url-ends'

// Local numeric constants allow esbuild to constant-fold offsets in the mobile web eager bundle.
const PART_PLAIN = 0
const PART_OTHER = 1
const PART_OPEN_DELIM = 2
const PART_CLOSE_DELIM = 3
const PART_BREAK = 4
const PART_CODE = 5
const MARK_STRIDE = 5
const M_OPEN = 0
const M_CLOSE = 1
const M_FIRST = 3
const M_LAST = 4

const startsSyntax = (k?: number) => k === PART_CODE || k === PART_OTHER || k === PART_OPEN_DELIM

const startsPunct = (s: string) => s.length > 0 && isPunctAt(s, 0, false, false)
const endsPunct = (s: string) => s.length > 0 && isPunctAt(s, s.length, true, false)
const startsWord = (s: string) => isWordAt(s, 0, false)
const endsWord = (s: string) => isWordAt(s, s.length, true)

/** Plain URLs that end exactly where rendered syntax begins, as part index to start offset. */
function findUrlsBeforeSyntax(parts: string[], partKinds: number[]): Map<number, number> {
  const textUrls = new Map<number, number>()
  // A rendered object ends the preceding URL. Ignore typed destinations and URLs inside code.
  const text = parts.map((part, i) => (partKinds[i] === PART_PLAIN ? part : ' '))
  const [urls, offsets] = computeUrlEnds(text, partKinds, false, true)
  let i = 0
  for (const [start, end] of urls) {
    while (i + 1 < offsets.length && offsets[i + 1]! <= start) {
      i++
    }
    const first = i
    while (i + 1 < offsets.length && offsets[i + 1]! < end) {
      i++
    }
    const next = nonEmpty(parts, i, 1)
    if (offsets[i]! + text[i]!.length === end && startsSyntax(partKinds[next])) {
      if (first !== i) {
        // Empty formatting can split an address into several text nodes.
        parts[first] = parts.slice(first, i + 1).join('')
        parts.fill('', first + 1, i + 1)
      }
      textUrls.set(first, start - offsets[first]!)
    }
  }
  return textUrls
}

function protectUrlsBeforeSyntax(parts: string[], partKinds: number[]): void {
  const lastSyntax = parts.length > 1 ? partKinds.findLastIndex(startsSyntax) : -1
  if (lastSyntax <= 0) {
    return
  }
  const textUrls = hasPlainUrl(parts, partKinds, lastSyntax)
    ? findUrlsBeforeSyntax(parts, partKinds)
    : new Map<number, number>()
  let laterClose = false
  for (let i = parts.length - 1; i > 0; i--) {
    laterClose ||= parts[i]!.includes(')')
    if (startsSyntax(partKinds[i])) {
      const prev = nonEmpty(parts, i, -1)
      protectUrl(parts, partKinds, prev, textUrls, laterClose)
      // An explicit link no longer needs the mark's escape after a trailing backslash.
      if (parts[i] === '\\' && partKinds[i] === PART_OPEN_DELIM && !parts[prev]?.endsWith('\\')) {
        parts[i] = ''
      }
    }
  }
}

type StarEdges = {
  prevIdx: number
  nextIdx: number
  prev: string
  next: string
  prevRun: number
  nextRun: number
  openLength: number
  closeLength: number
  firstPunct: boolean
  lastStr: string
}

/** Whether the literal stars after a mark's closer would join it and change the parse. */
function closerAbsorbsNextStars(partKinds: number[], edges: StarEdges): boolean {
  const { prevIdx, prev, next, prevRun, nextRun, closeLength, firstPunct } = edges
  if (nextRun === 0) {
    return false
  }
  if (prevRun === 1 && nextRun === 1) {
    return true
  }
  const openerIntra =
    prevIdx !== -1 &&
    partKinds[prevIdx] !== PART_BREAK &&
    (endsWord(prev) || (firstPunct && endsPunct(prev)))
  const flanksText =
    nextRun < next.length &&
    (isWordAt(next, nextRun, false) || (openerIntra && isPunctAt(next, nextRun, false, false)))
  return flanksText || (openerIntra && (closeLength + nextRun) % 3 !== 0)
}

/** Whether the literal stars before a mark's opener would join it and change the parse. */
function openerAbsorbsPrevStars(parts: string[], partKinds: number[], edges: StarEdges): boolean {
  const { prevIdx, nextIdx, prev, prevRun, nextRun, openLength, closeLength } = edges
  const beforeRun = prev.length - prevRun
  if (prevRun === 0 || oddBsAt(prev, beforeRun)) {
    return false
  }
  if ((prevRun === 1 && nextRun === 1) || (beforeRun > 0 && isWordAt(prev, beforeRun, true))) {
    return true
  }
  const followsClosedMark =
    prevRun === 1 &&
    beforeRun === 0 &&
    prevIdx > 0 &&
    partKinds[nonEmpty(parts, prevIdx, -1)] === PART_CLOSE_DELIM
  if (followsClosedMark) {
    return true
  }
  // CommonMark rule 9: runs that sum to a multiple of 3 cannot pair unless both are multiples of 3.
  const mergedLength = openLength + prevRun
  if ((mergedLength + closeLength) % 3 !== 0 || mergedLength % 3 === 0) {
    return false
  }
  if (beforeRun > 0 && edges.firstPunct && isPunctAt(prev, beforeRun, true, false)) {
    return true
  }
  const { lastStr } = edges
  const afterCloser = nextIdx !== -1 ? parts[nextIdx]! : ''
  return (
    nextIdx !== -1 &&
    partKinds[nextIdx] !== PART_BREAK &&
    lastStr.length > 0 &&
    ((endsWord(lastStr) && startsWord(afterCloser)) ||
      (startsPunct(afterCloser) && endsPunct(lastStr)))
  )
}

/** Protects literal `*`/`_`/`~` touching a mark's delimiters where joining would change the parse. */
function protectLiteralDelimiters(
  parts: string[],
  partKinds: number[],
  marks: number[],
  mark: number
): void {
  const openIdx = marks[mark + M_OPEN]!
  const closeIdx = marks[mark + M_CLOSE]!
  const prevIdx = nonEmpty(parts, openIdx, -1)
  const nextIdx = nonEmpty(parts, closeIdx, 1)
  const prev = prevIdx !== -1 ? parts[prevIdx]! : ''
  const next = nextIdx !== -1 ? parts[nextIdx]! : ''
  const delim = parts[openIdx]![0]!
  const delimCode = delim.charCodeAt(0)
  const prevRun = partKinds[prevIdx] === PART_PLAIN ? edgeRun(prev, delimCode, true) : 0
  const nextRun = partKinds[nextIdx] === PART_PLAIN ? edgeRun(next, delimCode, false) : 0
  if (prevRun === 0 && nextRun === 0) {
    return
  }
  const entity = `&#${delimCode};`
  const encodePrev = () => {
    parts[prevIdx] = prev.slice(0, prev.length - prevRun) + entity.repeat(prevRun)
  }
  const encodeNext = () => {
    parts[nextIdx] = entity.repeat(nextRun) + next.slice(nextRun)
  }
  if (delim !== '*') {
    const bothShort = prevRun === 1 && nextRun === 1
    if (delim === '~' ? prevRun > 0 : bothShort) {
      encodePrev()
    }
    if (delim === '~' ? nextRun > 0 : bothShort) {
      encodeNext()
    }
    return
  }
  const firstIdx = marks[mark + M_FIRST]!
  const lastIdx = marks[mark + M_LAST]!
  const edges: StarEdges = {
    prevIdx,
    nextIdx,
    prev,
    next,
    prevRun,
    nextRun,
    openLength: parts[openIdx]!.length,
    closeLength: parts[closeIdx]!.length,
    firstPunct: firstIdx !== -1 && startsPunct(parts[firstIdx]!),
    lastStr: lastIdx !== -1 ? parts[lastIdx]! : ''
  }
  if (closerAbsorbsNextStars(partKinds, edges)) {
    encodeNext()
  }
  if (openerAbsorbsPrevStars(parts, partKinds, edges)) {
    encodePrev()
  }
}

/** Nearest non-star-delimiter neighbours, which avoid O(depth^2) walks on deeply nested marks. */
function nearestContent(parts: string[], partKinds: number[]): [Int32Array, Int32Array] {
  const n = parts.length
  const leftIdx = new Int32Array(n)
  const rightIdx = new Int32Array(n)
  const isContent = (i: number) =>
    parts[i]!.length > 0 &&
    !(
      (partKinds[i] === PART_OPEN_DELIM || partKinds[i] === PART_CLOSE_DELIM) &&
      parts[i]![0] === '*'
    )
  for (let i = 0, left = -1, right = -1; i < n; i++) {
    leftIdx[i] = left
    if (isContent(i)) {
      left = i
    }
    const j = n - 1 - i
    rightIdx[j] = right
    if (isContent(j)) {
      right = j
    }
  }
  return [leftIdx, rightIdx]
}

/** Encodes CommonMark word/punct boundaries for active `*`/`**` marks in O(N). */
function encodeStarBoundaries(parts: string[], partKinds: number[], marks: number[]): void {
  const [leftIdx, rightIdx] = nearestContent(parts, partKinds)
  // Punctuation just inside a delimiter stops it from opening or closing against a word outside.
  const encodeWordBefore = (openIdx: number, closeIdx: number): boolean => {
    const first = rightIdx[openIdx]!
    const before = leftIdx[openIdx]!
    if (
      first === -1 ||
      first >= closeIdx ||
      !startsPunct(parts[first]!) ||
      before === -1 ||
      partKinds[before] !== PART_PLAIN ||
      !endsWord(parts[before]!)
    ) {
      return false
    }
    parts[before] = encodeEdge(parts[before]!, true)
    return true
  }
  const encodeWordAfter = (openIdx: number, closeIdx: number): boolean => {
    const last = leftIdx[closeIdx]!
    const after = rightIdx[closeIdx]!
    if (
      !parts[closeIdx] ||
      last === -1 ||
      last <= openIdx ||
      !endsPunct(parts[last]!) ||
      after === -1
    ) {
      return false
    }
    const text = parts[after]!
    if (partKinds[after] === PART_PLAIN && startsWord(text)) {
      parts[after] = encodeEdge(text, false)
      return true
    }
    if (partKinds[after] === PART_OTHER && /^https?:\/\//i.test(text)) {
      parts[after] = explicitLink(text)
      return true
    }
    return false
  }
  for (let pass = 0; pass < 2; pass++) {
    let changed = false
    for (let b = 0; b < marks.length; b += MARK_STRIDE) {
      const openIdx = marks[b + M_OPEN]!
      if (openIdx === -1 || !isStarDelimiter(parts[openIdx]!)) {
        continue
      }
      const closeIdx = marks[b + M_CLOSE]!
      changed = encodeWordBefore(openIdx, closeIdx) || changed
      changed = encodeWordAfter(openIdx, closeIdx) || changed
    }
    if (!changed) {
      break
    }
  }
}

// Single O(N) finalizer over emitted parts: resolves preserved `_` marks, coalesces touching identical
// marks (preserving code/URL/link boundaries), protects literal delimiters, and encodes word/punct boundaries.
export function finalizeMarks(
  parts: string[],
  partKinds: number[],
  marks: number[] | null,
  hasPreservedUnder: boolean,
  allowBareUrls: boolean
): void {
  if (allowBareUrls) {
    protectUrlsBeforeSyntax(parts, partKinds)
  }
  if (!marks) {
    return
  }
  const markAt = new Int32Array(parts.length).fill(-1)
  for (let b = 0; b < marks.length; b += MARK_STRIDE) {
    markAt[marks[b + M_OPEN]!] = markAt[marks[b + M_CLOSE]!] = b
  }
  if (hasPreservedUnder) {
    resolveUnder(parts, partKinds, marks, markAt)
  }
  coalesceTouchingMarks(parts, partKinds, marks, markAt)

  let hasStarMark = false
  for (let b = 0; b < marks.length; b += MARK_STRIDE) {
    const openIdx = marks[b + M_OPEN]!
    if (openIdx === -1 || !parts[openIdx] || !parts[marks[b + M_CLOSE]!]) {
      continue
    }
    hasStarMark ||= isStarDelimiter(parts[openIdx]!)
    protectLiteralDelimiters(parts, partKinds, marks, b)
  }
  if (hasStarMark) {
    encodeStarBoundaries(parts, partKinds, marks)
  }
}
