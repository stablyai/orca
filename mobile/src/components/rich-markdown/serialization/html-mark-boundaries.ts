import { isPunctAt, isWordAt } from './markdown-emphasis-boundaries'
import {
  countEdgeChar,
  encodeEdgeChar,
  findNonEmpty,
  hasOddBackslashBefore,
  M_CLOSE,
  M_FIRST,
  M_LAST,
  M_OPEN,
  MARK_STRIDE,
  PART_BREAK,
  PART_CLOSE_DELIM,
  PART_OPEN_DELIM,
  PART_OTHER,
  PART_PLAIN,
  resolvePreservedUnderMarks
} from './html-emphasis-delimiter'

// Single O(N) finalizer over emitted parts: resolves preserved `_` marks, coalesces touching identical
// marks (preserving code/URL/link boundaries), protects literal delimiters, and encodes word/punct boundaries.
export function finalizeEmittedMarks(
  parts: string[],
  partKinds: number[],
  marks: number[],
  hasPreservedUnder: boolean
): void {
  const n = parts.length
  const markCount = marks.length
  const markAt = new Int32Array(n).fill(-1)
  for (let b = 0; b < markCount; b += MARK_STRIDE) {
    markAt[marks[b + M_OPEN]!] = b
    markAt[marks[b + M_CLOSE]!] = b
  }

  if (hasPreservedUnder) {
    resolvePreservedUnderMarks(parts, partKinds, marks, markAt)
  }

  // Coalesce touching identical `*`/`**`/`~~` delimiters across transparent wrappers & fallbacks in O(N),
  // unless removing the boundary would merge backtick code spans or extend a bare URL into prose.
  const activeIndices: number[] = []
  for (let i = 0; i < n; i++) {
    const p = parts[i]!
    if (!p) {
      continue
    }
    const k = partKinds[i]!
    if (k === PART_OPEN_DELIM && (p === '*' || p === '**' || p === '~~')) {
      const prevIdx = activeIndices.at(-1)
      if (
        prevIdx !== undefined &&
        partKinds[prevIdx] === PART_CLOSE_DELIM &&
        parts[prevIdx] === p
      ) {
        const beforeClose = activeIndices.length >= 2 ? activeIndices.at(-2)! : -1
        const afterOpen = findNonEmpty(parts, i, 1)
        const leftText = beforeClose !== -1 ? parts[beforeClose]! : ''
        const rightText = afterOpen !== -1 ? parts[afterOpen]! : ''
        const tokenCollision =
          (leftText.endsWith('`') && rightText.startsWith('`')) ||
          (beforeClose !== -1 &&
            partKinds[beforeClose] === PART_OTHER &&
            /^https?:\/\//i.test(leftText) &&
            rightText.length > 0 &&
            !/^\s/.test(rightText))
        const leftB = markAt[prevIdx]!
        const rightB = markAt[i]!
        if (!tokenCollision) {
          if (
            beforeClose !== -1 &&
            partKinds[beforeClose] === PART_PLAIN &&
            leftText.endsWith('!') &&
            rightText.startsWith('[')
          ) {
            parts[beforeClose] = `${leftText.slice(0, -1)}&#33;`
          }
          parts[prevIdx] = ''
          parts[i] = ''
          if (leftB !== -1 && rightB !== -1) {
            const rc = marks[rightB + M_CLOSE]!
            marks[leftB + M_CLOSE] = rc
            marks[leftB + M_LAST] = marks[rightB + M_LAST]!
            markAt[rc] = leftB
            marks[rightB + M_OPEN] = -1
          }
          activeIndices.pop()
          continue
        }
        // Keep colliding code/bare-URL boundaries separated by switching the right mark to `_`/`__` when safe.
        if (rightB !== -1 && p !== '~~') {
          const rc = marks[rightB + M_CLOSE]!
          const afterRight = findNonEmpty(parts, rc, 1)
          if (afterRight === -1 || !isWordAt(parts[afterRight]!, 0, false)) {
            for (let j = i + 1; j < rc; j++) {
              if (partKinds[j] === PART_PLAIN && parts[j]!.includes('_')) {
                parts[j] = parts[j]!.replace(/_/g, '&#95;')
              }
            }
            const under = p === '**' ? '__' : '_'
            parts[i] = under
            parts[rc] = under
          }
        }
      }
    }
    activeIndices.push(i)
  }

  // Protect literal `*`/`_`/`~` touching active delimiters where joining them would change the parse.
  for (let b = 0; b < markCount; b += MARK_STRIDE) {
    const openIdx = marks[b + M_OPEN]!
    if (openIdx === -1) {
      continue
    }
    const closeIdx = marks[b + M_CLOSE]!
    const openDelim = parts[openIdx]!
    const closeDelim = parts[closeIdx]!
    if (!openDelim || !closeDelim) {
      continue
    }
    const prevIdx = findNonEmpty(parts, openIdx, -1)
    const nextIdx = findNonEmpty(parts, closeIdx, 1)
    const prev = prevIdx !== -1 ? parts[prevIdx]! : ''
    const next = nextIdx !== -1 ? parts[nextIdx]! : ''
    const dChar = openDelim[0]!
    const dCode = dChar.charCodeAt(0)
    const prevRun =
      prevIdx !== -1 && partKinds[prevIdx] === PART_PLAIN && prev.endsWith(dChar)
        ? countEdgeChar(prev, dCode, true)
        : 0
    const nextRun =
      nextIdx !== -1 && partKinds[nextIdx] === PART_PLAIN && next.startsWith(dChar)
        ? countEdgeChar(next, dCode, false)
        : 0
    if (prevRun === 0 && nextRun === 0) {
      continue
    }
    const entity = dChar === '*' ? '&#42;' : dChar === '_' ? '&#95;' : '&#126;'
    const bothShort = prevRun === 1 && nextRun === 1
    if (dChar === '~' || dChar === '_') {
      if (dChar === '~' ? prevRun > 0 : bothShort) {
        parts[prevIdx] = prev.slice(0, prev.length - prevRun) + entity.repeat(prevRun)
      }
      if (dChar === '~' ? nextRun > 0 : bothShort) {
        parts[nextIdx] = entity.repeat(nextRun) + next.slice(nextRun)
      }
      continue
    }

    const firstIdx = marks[b + M_FIRST]!
    const lastIdx = marks[b + M_LAST]!
    const firstStr = firstIdx !== -1 ? parts[firstIdx]! : ''
    const lastStr = lastIdx !== -1 ? parts[lastIdx]! : ''
    const openerIntraword =
      prevIdx !== -1 &&
      partKinds[prevIdx] !== PART_BREAK &&
      (isWordAt(prev, prev.length, true) ||
        (isPunctAt(prev, prev.length, true, false) &&
          firstStr.length > 0 &&
          isPunctAt(firstStr, 0, false, false)))
    if (nextRun > 0) {
      const wordOrPunctAfter =
        nextRun < next.length &&
        (isWordAt(next, nextRun, false) ||
          (isPunctAt(next, nextRun, false, false) && openerIntraword))
      if (
        bothShort ||
        wordOrPunctAfter ||
        (openerIntraword && (closeDelim.length + nextRun) % 3 !== 0)
      ) {
        parts[nextIdx] = entity.repeat(nextRun) + next.slice(nextRun)
      }
    }
    if (prevRun > 0) {
      const beforeStar = prev.length - prevRun
      const escaped = hasOddBackslashBefore(prev, beforeStar)
      const wordBeforeStar = beforeStar > 0 && isWordAt(prev, beforeStar, true)
      const openerMergedBoth =
        beforeStar > 0 &&
        isPunctAt(prev, beforeStar, true, false) &&
        firstStr.length > 0 &&
        isPunctAt(firstStr, 0, false, false)
      const curNext = nextIdx !== -1 ? parts[nextIdx]! : ''
      const closerIntraword =
        nextIdx !== -1 &&
        partKinds[nextIdx] !== PART_BREAK &&
        lastStr.length > 0 &&
        ((isWordAt(lastStr, lastStr.length, true) && isWordAt(curNext, 0, false)) ||
          (isPunctAt(curNext, 0, false, false) && isPunctAt(lastStr, lastStr.length, true, false)))
      const mergedLen = openDelim.length + prevRun
      const rule9Conflict =
        (openerMergedBoth || closerIntraword) &&
        (mergedLen + closeDelim.length) % 3 === 0 &&
        mergedLen % 3 !== 0
      const betweenMarks =
        prevRun === 1 &&
        beforeStar === 0 &&
        prevIdx > 0 &&
        partKinds[findNonEmpty(parts, prevIdx, -1)] === PART_CLOSE_DELIM
      if (!escaped && (bothShort || wordBeforeStar || betweenMarks || rule9Conflict)) {
        parts[prevIdx] = prev.slice(0, beforeStar) + entity.repeat(prevRun)
      }
    }
  }

  let hasStarMark = false
  for (let b = 0; b < markCount; b += MARK_STRIDE) {
    const oi = marks[b + M_OPEN]!
    if (oi !== -1 && (parts[oi] === '*' || parts[oi] === '**')) {
      hasStarMark = true
      break
    }
  }
  if (!hasStarMark) {
    return
  }

  // Encode CommonMark word/punct boundaries for active `*`/`**` marks in O(N) using precomputed
  // nearest non-star-delim neighbor tables (avoids O(depth^2) walks on deeply nested marks).
  const leftIdx = new Int32Array(n)
  const rightIdx = new Int32Array(n)
  const isTarget = (i: number): boolean => {
    const p = parts[i]!
    return (
      p.length > 0 &&
      !((partKinds[i] === PART_OPEN_DELIM || partKinds[i] === PART_CLOSE_DELIM) && p[0] === '*')
    )
  }
  for (let i = 0, prevTarget = -1; i < n; i++) {
    leftIdx[i] = prevTarget
    if (isTarget(i)) {
      prevTarget = i
    }
  }
  for (let i = n - 1, nextTarget = -1; i >= 0; i--) {
    rightIdx[i] = nextTarget
    if (isTarget(i)) {
      nextTarget = i
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    let changed = false
    for (let b = 0; b < markCount; b += MARK_STRIDE) {
      const oi = marks[b + M_OPEN]!
      if (oi === -1) {
        continue
      }
      const openDelim = parts[oi]!
      if (openDelim !== '*' && openDelim !== '**') {
        continue
      }
      const ci = marks[b + M_CLOSE]!
      const fi = rightIdx[oi]!
      const liInner = leftIdx[ci]!
      const first = fi !== -1 && fi < ci ? parts[fi]! : ''
      const last = liInner !== -1 && liInner > oi ? parts[liInner]! : ''
      if (first && isPunctAt(first, 0, false, false)) {
        const li = leftIdx[oi]!
        if (
          li !== -1 &&
          partKinds[li] === PART_PLAIN &&
          isWordAt(parts[li]!, parts[li]!.length, true)
        ) {
          parts[li] = encodeEdgeChar(parts[li]!, true)
          changed = true
        }
      }
      if (parts[ci] && last && isPunctAt(last, last.length, true, false)) {
        const ri = rightIdx[ci]!
        if (ri !== -1) {
          const rp = parts[ri]!
          if (partKinds[ri] === PART_PLAIN && isWordAt(rp, 0, false)) {
            parts[ri] = encodeEdgeChar(rp, false)
            changed = true
          } else if (partKinds[ri] === PART_OTHER && /^https?:\/\//i.test(rp)) {
            parts[ri] = `[${rp}](${rp})`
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
