import {
  isPunctAfter,
  isPunctBefore,
  isWordCharAfter,
  isWordCharBefore
} from './markdown-emphasis-boundaries'
import {
  advanceEdgeLeft,
  advanceEdgeRight,
  countCharEnd,
  countCharStart,
  encodeConflictingStars,
  encodeLeadingChar,
  encodeTrailingChar,
  hasOddBackslashBefore,
  nextNonEmptyIdx,
  PART_BREAK,
  PART_CLOSE_DELIM,
  PART_OPEN_DELIM,
  PART_OTHER,
  PART_PLAIN,
  prevNonEmptyIdx,
  type EdgeState,
  type EmittedMark
} from './html-emphasis-delimiter'

// Single O(N) finalizer over emitted parts: resolves preserved `_` marks, coalesces touching identical
// marks (preserving code/URL token boundaries), protects literal delimiters, and encodes word/punct boundaries.
export function finalizeEmittedMarks(
  parts: string[],
  partKinds: number[],
  marks: EmittedMark[],
  hasPreservedUnder: boolean
): void {
  const n = parts.length
  const markAt = new Int32Array(n).fill(-1)
  for (let mi = 0; mi < marks.length; mi++) {
    const m = marks[mi]!
    markAt[m.openIdx] = mi
    markAt[m.closeIdx] = mi
  }

  if (hasPreservedUnder) {
    let prevEdge: EdgeState = 0
    for (let i = 0; i < n; i++) {
      const mi = markAt[i]!
      const m = mi !== -1 && partKinds[i] === PART_OPEN_DELIM ? marks[mi] : undefined
      if (m?.preservedUnder) {
        if (prevEdge === 1 || prevEdge === 3) {
          m.blocked = true
        }
        if (m.blocked) {
          parts[i] = m.kind === 'strong' ? '**' : '*'
          parts[m.closeIdx] = parts[i]!
        }
      }
      prevEdge = advanceEdgeLeft(prevEdge, parts[i]!, partKinds[i]!)
    }
    let nextEdge: EdgeState = 0
    for (let i = n - 1; i >= 0; i--) {
      const mi = markAt[i]!
      const m = mi !== -1 && partKinds[i] === PART_CLOSE_DELIM ? marks[mi] : undefined
      if (m?.preservedUnder && !m.blocked && (nextEdge === 1 || nextEdge === 3)) {
        m.blocked = true
        parts[m.openIdx] = m.kind === 'strong' ? '**' : '*'
        parts[i] = parts[m.openIdx]!
      }
      nextEdge = advanceEdgeRight(nextEdge, parts[i]!, partKinds[i]!)
    }
    let blockedDepth = 0
    for (let i = 0; i < n; i++) {
      const mi = markAt[i]!
      const kind = partKinds[i]!
      if (mi !== -1 && (kind === PART_OPEN_DELIM || kind === PART_CLOSE_DELIM)) {
        const m = marks[mi]!
        if (m.preservedUnder && m.blocked) {
          blockedDepth += kind === PART_OPEN_DELIM ? 1 : -1
        }
      } else if (blockedDepth > 0 && kind === PART_PLAIN && parts[i]!.includes('*')) {
        parts[i] = encodeConflictingStars(parts[i]!)
      }
    }
  }

  // Coalesce touching identical `*`/`**`/`~~` delimiters across transparent wrappers & fallbacks in O(N),
  // unless removing the boundary would merge backtick code spans or extend a bare URL into prose.
  const activeIndices: number[] = []
  for (let i = 0; i < parts.length; i++) {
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
        const afterOpen = nextNonEmptyIdx(parts, i)
        const leftText = beforeClose !== -1 ? parts[beforeClose]! : ''
        const rightText = afterOpen !== -1 ? parts[afterOpen]! : ''
        const tokenCollision =
          (leftText.endsWith('`') && rightText.startsWith('`')) ||
          (beforeClose !== -1 &&
            partKinds[beforeClose] === PART_OTHER &&
            /^https?:\/\//i.test(leftText) &&
            rightText.length > 0 &&
            !/^\s/.test(rightText))
        const leftMi = markAt[prevIdx]!
        const rightMi = markAt[i]!
        const leftMark = leftMi !== -1 ? marks[leftMi] : undefined
        const rightMark = rightMi !== -1 ? marks[rightMi] : undefined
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
          if (leftMark && rightMark) {
            leftMark.closeIdx = rightMark.closeIdx
            leftMark.lastContentIdx = rightMark.lastContentIdx
            markAt[rightMark.closeIdx] = leftMi
            rightMark.openIdx = -1
          }
          activeIndices.pop()
          continue
        }
        // Keep colliding code/bare-URL boundaries separated by switching the right mark to `_`/`__` when safe.
        if (rightMark && p !== '~~' && !rightText.includes('_')) {
          const under = p === '**' ? '__' : '_'
          const afterRight = nextNonEmptyIdx(parts, rightMark.closeIdx)
          const wordAfterRight = afterRight !== -1 && isWordCharAfter(parts[afterRight]!, 0)
          if (!wordAfterRight) {
            parts[i] = under
            parts[rightMark.closeIdx] = under
          }
        }
      }
    }
    activeIndices.push(i)
  }

  // Protect literal `*`/`_`/`~` touching active delimiters where joining them would change the parse.
  for (const m of marks) {
    const openDelim = m.openIdx !== -1 ? parts[m.openIdx]! : ''
    const closeDelim = m.openIdx !== -1 ? parts[m.closeIdx]! : ''
    if (!openDelim || !closeDelim) {
      continue
    }
    const prevIdx = prevNonEmptyIdx(parts, m.openIdx)
    const nextIdx = nextNonEmptyIdx(parts, m.closeIdx)
    const prev = prevIdx !== -1 ? parts[prevIdx]! : ''
    const next = nextIdx !== -1 ? parts[nextIdx]! : ''
    const dChar = openDelim[0]!
    const prevRun =
      prevIdx !== -1 && partKinds[prevIdx] === PART_PLAIN && prev.endsWith(dChar)
        ? countCharEnd(prev, dChar)
        : 0
    const nextRun =
      nextIdx !== -1 && partKinds[nextIdx] === PART_PLAIN && next.startsWith(dChar)
        ? countCharStart(next, dChar)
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

    // Star mark: protect literal `*` when it merges into a Rule 9/10 conflict or adds an outer mark.
    const firstStr = m.firstContentIdx !== -1 ? parts[m.firstContentIdx]! : ''
    const lastStr = m.lastContentIdx !== -1 ? parts[m.lastContentIdx]! : ''
    const openerIntraword =
      prevIdx !== -1 &&
      partKinds[prevIdx] !== PART_BREAK &&
      (isWordCharBefore(prev, prev.length) ||
        (isPunctBefore(prev, prev.length, false) &&
          firstStr.length > 0 &&
          isPunctAfter(firstStr, 0, false)))
    if (nextRun > 0) {
      const afterStar = nextRun
      const wordOrPunctAfter =
        afterStar < next.length &&
        (isWordCharAfter(next, afterStar) ||
          (isPunctAfter(next, afterStar, false) && openerIntraword))
      if (
        bothShort ||
        wordOrPunctAfter ||
        (openerIntraword && (closeDelim.length + nextRun) % 3 !== 0)
      ) {
        parts[nextIdx] = entity.repeat(nextRun) + next.slice(afterStar)
      }
    }
    if (prevRun > 0) {
      const beforeStar = prev.length - prevRun
      const escaped = hasOddBackslashBefore(prev, beforeStar)
      const wordBeforeStar = beforeStar > 0 && isWordCharBefore(prev, beforeStar)
      const punctBeforeStar = beforeStar > 0 && isPunctBefore(prev, beforeStar, false)
      const openerMergedBoth =
        punctBeforeStar && firstStr.length > 0 && isPunctAfter(firstStr, 0, false)
      const curNext = nextIdx !== -1 ? parts[nextIdx]! : ''
      const closerIntraword =
        nextIdx !== -1 &&
        partKinds[nextIdx] !== PART_BREAK &&
        ((lastStr.length > 0 &&
          isWordCharBefore(lastStr, lastStr.length) &&
          isWordCharAfter(curNext, 0)) ||
          (isPunctAfter(curNext, 0, false) &&
            lastStr.length > 0 &&
            isPunctBefore(lastStr, lastStr.length, false)))
      const mergedLen = openDelim.length + prevRun
      const rule9Conflict =
        (openerMergedBoth || closerIntraword) &&
        (mergedLen + closeDelim.length) % 3 === 0 &&
        mergedLen % 3 !== 0
      const betweenMarks =
        prevRun === 1 &&
        beforeStar === 0 &&
        prevIdx > 0 &&
        partKinds[prevNonEmptyIdx(parts, prevIdx)] === PART_CLOSE_DELIM
      if (!escaped && (bothShort || wordBeforeStar || betweenMarks || rule9Conflict)) {
        parts[prevIdx] = prev.slice(0, beforeStar) + entity.repeat(prevRun)
      }
    }
  }

  if (
    !marks.some((m) => m.openIdx !== -1 && (parts[m.openIdx] === '*' || parts[m.openIdx] === '**'))
  ) {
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
    for (const m of marks) {
      const openDelim = m.openIdx !== -1 ? parts[m.openIdx]! : ''
      const closeDelim = m.openIdx !== -1 ? parts[m.closeIdx]! : ''
      if (openDelim !== '*' && openDelim !== '**') {
        continue
      }
      const firstIdx = rightIdx[m.openIdx]!
      const lastIdx = leftIdx[m.closeIdx]!
      const first = firstIdx !== -1 && firstIdx < m.closeIdx ? parts[firstIdx]! : ''
      const last = lastIdx !== -1 && lastIdx > m.openIdx ? parts[lastIdx]! : ''
      if (first && isPunctAfter(first, 0, false)) {
        const li = leftIdx[m.openIdx]!
        if (
          li !== -1 &&
          partKinds[li] === PART_PLAIN &&
          isWordCharBefore(parts[li]!, parts[li]!.length)
        ) {
          parts[li] = encodeTrailingChar(parts[li]!)
          changed = true
        }
      }
      if (closeDelim && last && isPunctBefore(last, last.length, false)) {
        const ri = rightIdx[m.closeIdx]!
        if (ri !== -1) {
          const rp = parts[ri]!
          if (partKinds[ri] === PART_PLAIN && isWordCharAfter(rp, 0)) {
            parts[ri] = encodeLeadingChar(rp)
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
