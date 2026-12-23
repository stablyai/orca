import { isPunctAt, isWordAt } from './markdown-emphasis-boundaries'
import { edgeRun, encodeEdge, nonEmpty, oddBsAt, resolveUnder } from './html-emphasis-delimiter'
import { explicitLink, protectUrl } from './html-inline-elements'
import { computeUrlEnds, hasPlainUrl } from './markdown-inline-url-ends'
import { endsWithUrl } from './markdown-code-span-boundaries'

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

// Single O(N) finalizer over emitted parts: resolves preserved `_` marks, coalesces touching identical
// marks (preserving code/URL/link boundaries), protects literal delimiters, and encodes word/punct boundaries.
export function finalizeMarks(
  parts: string[],
  partKinds: number[],
  marks: number[] | null,
  hasPreservedUnder: boolean,
  allowBareUrls: boolean
): void {
  const n = parts.length
  const lastSyntax = allowBareUrls && n > 1 ? partKinds.findLastIndex(startsSyntax) : -1
  if (lastSyntax > 0) {
    const textUrls = new Map<number, number>()
    if (hasPlainUrl(parts, partKinds, lastSyntax)) {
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
    }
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
  if (!marks) {
    return
  }
  const markCount = marks.length
  const markAt = new Int32Array(n).fill(-1)
  for (let b = 0; b < markCount; b += MARK_STRIDE) {
    markAt[marks[b + M_OPEN]!] = markAt[marks[b + M_CLOSE]!] = b
  }
  if (hasPreservedUnder) {
    resolveUnder(parts, partKinds, marks, markAt)
  }

  // Coalesce touching identical `*`/`**`/`~~` delimiters across transparent wrappers & fallbacks in O(N),
  // unless removing the boundary would merge backtick code spans or extend a bare URL into prose.
  const isStar = (s: string) => s === '*' || s === '**'
  const active: number[] = []
  let underEncodedEnd = 0
  for (let i = 0; i < n; i++) {
    const p = parts[i]!
    if (!p) {
      continue
    }
    const prevIdx = active.at(-1)
    if (
      partKinds[i] === PART_OPEN_DELIM &&
      (isStar(p) || p === '~~') &&
      prevIdx !== undefined &&
      partKinds[prevIdx] === PART_CLOSE_DELIM &&
      parts[prevIdx] === p
    ) {
      const beforeClose = active.length > 1 ? active.at(-2)! : -1
      const afterOpen = nonEmpty(parts, i, 1)
      const left = beforeClose !== -1 ? parts[beforeClose]! : ''
      const right = afterOpen !== -1 ? parts[afterOpen]! : ''
      const oneCodePlain =
        (partKinds[beforeClose] === PART_CODE && partKinds[afterOpen] === PART_PLAIN) ||
        (partKinds[beforeClose] === PART_PLAIN &&
          partKinds[afterOpen] === PART_CODE &&
          !endsWithUrl(parts, partKinds, active, active.length - 2))
      const collide =
        (left.endsWith('`') && right.startsWith('`') && !oneCodePlain) ||
        (beforeClose !== -1 &&
          partKinds[beforeClose] === PART_OTHER &&
          /^https?:\/\//i.test(left) &&
          right.length > 0 &&
          !/^\s/.test(right))
      const leftB = markAt[prevIdx]!
      const rightB = markAt[i]!
      if (!collide) {
        if (
          beforeClose !== -1 &&
          partKinds[beforeClose] === PART_PLAIN &&
          left.endsWith('!') &&
          right.startsWith('[')
        ) {
          parts[beforeClose] = `${left.slice(0, -1)}&#33;`
        }
        parts[prevIdx] = parts[i] = ''
        if (leftB !== -1 && rightB !== -1) {
          const rc = marks[rightB + M_CLOSE]!
          marks[leftB + M_CLOSE] = rc
          marks[leftB + M_LAST] = marks[rightB + M_LAST]!
          markAt[rc] = leftB
          marks[rightB + M_OPEN] = -1
        }
        active.pop()
        continue
      }
      // Keep colliding code/bare-URL boundaries separated by switching the right mark to `_`/`__` when safe.
      if (rightB !== -1 && p !== '~~') {
        const rc = marks[rightB + M_CLOSE]!
        const afterRight = nonEmpty(parts, rc, 1)
        const wordAfter = afterRight !== -1 && isWordAt(parts[afterRight]!, 0, false)
        if (!wordAfter || partKinds[afterRight] === PART_PLAIN) {
          if (wordAfter) {
            parts[afterRight] = encodeEdge(parts[afterRight]!, false)
          }
          for (let j = Math.max(i + 1, underEncodedEnd); j < rc; j++) {
            if (partKinds[j] === PART_PLAIN && parts[j]!.includes('_')) {
              parts[j] = parts[j]!.replace(/_/g, '&#95;')
            }
          }
          if (rc > underEncodedEnd) {
            underEncodedEnd = rc
          }
          parts[i] = parts[rc] = p === '**' ? '__' : '_'
        }
      }
    }
    active.push(i)
  }

  // Protect literal `*`/`_`/`~` touching active delimiters where joining them would change the parse.
  let hasStarMark = false
  const punct = (s: string, before: boolean) =>
    s.length > 0 && isPunctAt(s, before ? s.length : 0, before, false)
  const word = (s: string, before: boolean) => isWordAt(s, before ? s.length : 0, before)
  for (let b = 0; b < markCount; b += MARK_STRIDE) {
    const oi = marks[b + M_OPEN]!
    const ci = marks[b + M_CLOSE]!
    const openDelim = oi !== -1 ? parts[oi]! : ''
    const closeDelim = oi !== -1 ? parts[ci]! : ''
    if (!openDelim || !closeDelim) {
      continue
    }
    if (isStar(openDelim)) {
      hasStarMark = true
    }
    const prevIdx = nonEmpty(parts, oi, -1)
    const nextIdx = nonEmpty(parts, ci, 1)
    const prev = prevIdx !== -1 ? parts[prevIdx]! : ''
    const next = nextIdx !== -1 ? parts[nextIdx]! : ''
    const dChar = openDelim[0]!
    const dCode = dChar.charCodeAt(0)
    const prevRun =
      prevIdx !== -1 && partKinds[prevIdx] === PART_PLAIN && prev.endsWith(dChar)
        ? edgeRun(prev, dCode, true)
        : 0
    const nextRun =
      nextIdx !== -1 && partKinds[nextIdx] === PART_PLAIN && next.startsWith(dChar)
        ? edgeRun(next, dCode, false)
        : 0
    if (prevRun === 0 && nextRun === 0) {
      continue
    }
    const entity = `&#${dCode};`
    const encodePrev = () => {
      parts[prevIdx] = prev.slice(0, prev.length - prevRun) + entity.repeat(prevRun)
    }
    const encodeNext = () => {
      parts[nextIdx] = entity.repeat(nextRun) + next.slice(nextRun)
    }
    const bothShort = prevRun === 1 && nextRun === 1
    if (dChar !== '*') {
      if (dChar === '~' ? prevRun > 0 : bothShort) {
        encodePrev()
      }
      if (dChar === '~' ? nextRun > 0 : bothShort) {
        encodeNext()
      }
      continue
    }
    const fi = marks[b + M_FIRST]!
    const li = marks[b + M_LAST]!
    const firstPunct = fi !== -1 && punct(parts[fi]!, false)
    const lastStr = li !== -1 ? parts[li]! : ''
    const openerIntra =
      prevIdx !== -1 &&
      partKinds[prevIdx] !== PART_BREAK &&
      (word(prev, true) || (firstPunct && punct(prev, true)))
    if (
      nextRun > 0 &&
      (bothShort ||
        (nextRun < next.length &&
          (isWordAt(next, nextRun, false) ||
            (openerIntra && isPunctAt(next, nextRun, false, false)))) ||
        (openerIntra && (closeDelim.length + nextRun) % 3 !== 0))
    ) {
      encodeNext()
    }
    if (prevRun > 0) {
      const bs = prev.length - prevRun
      if (!oddBsAt(prev, bs)) {
        const curNext = nextIdx !== -1 ? parts[nextIdx]! : ''
        const mergedLen = openDelim.length + prevRun
        const closerIntra =
          nextIdx !== -1 &&
          partKinds[nextIdx] !== PART_BREAK &&
          lastStr.length > 0 &&
          ((word(lastStr, true) && word(curNext, false)) ||
            (punct(curNext, false) && punct(lastStr, true)))
        const rule9 =
          ((bs > 0 && firstPunct && isPunctAt(prev, bs, true, false)) || closerIntra) &&
          (mergedLen + closeDelim.length) % 3 === 0 &&
          mergedLen % 3 !== 0
        const between =
          prevRun === 1 &&
          bs === 0 &&
          prevIdx > 0 &&
          partKinds[nonEmpty(parts, prevIdx, -1)] === PART_CLOSE_DELIM
        if (bothShort || (bs > 0 && isWordAt(prev, bs, true)) || between || rule9) {
          encodePrev()
        }
      }
    }
  }

  if (!hasStarMark) {
    return
  }

  // Encode CommonMark word/punct boundaries for active `*`/`**` marks in O(N) using precomputed
  // nearest non-star-delim neighbor tables (avoids O(depth^2) walks on deeply nested marks).
  const leftIdx = new Int32Array(n)
  const rightIdx = new Int32Array(n)
  const isTarget = (i: number) =>
    parts[i]!.length > 0 &&
    !(
      (partKinds[i] === PART_OPEN_DELIM || partKinds[i] === PART_CLOSE_DELIM) &&
      parts[i]![0] === '*'
    )
  for (let i = 0, lp = -1, rp = -1; i < n; i++) {
    leftIdx[i] = lp
    if (isTarget(i)) {
      lp = i
    }
    const j = n - 1 - i
    rightIdx[j] = rp
    if (isTarget(j)) {
      rp = j
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    let changed = false
    for (let b = 0; b < markCount; b += MARK_STRIDE) {
      const oi: number = marks[b + M_OPEN]!
      if (oi === -1 || !isStar(parts[oi]!)) {
        continue
      }
      const ci: number = marks[b + M_CLOSE]!
      const fi = rightIdx[oi]!
      const liInner = leftIdx[ci]!
      if (fi !== -1 && fi < ci && punct(parts[fi]!, false)) {
        const li = leftIdx[oi]!
        if (li !== -1 && partKinds[li] === PART_PLAIN && word(parts[li]!, true)) {
          parts[li] = encodeEdge(parts[li]!, true)
          changed = true
        }
      }
      if (parts[ci] && liInner !== -1 && liInner > oi && punct(parts[liInner]!, true)) {
        const ri = rightIdx[ci]!
        if (ri !== -1) {
          const rp = parts[ri]!
          if (partKinds[ri] === PART_PLAIN && word(rp, false)) {
            parts[ri] = encodeEdge(rp, false)
            changed = true
          } else if (partKinds[ri] === PART_OTHER && /^https?:\/\//i.test(rp)) {
            parts[ri] = explicitLink(rp)
            changed = true
          }
        }
      }
    }
    if (!changed) {
      break
    }
  }
}
