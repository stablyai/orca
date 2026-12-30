import { diffChars, diffWordsWithSpace, wordsWithSpaceDiff, type ChangeObject } from 'diff'
import { mergeLargeHunkWithAnchors } from './rich-markdown-anchor-window-merge'
import { diffWithinBudget, type DiffBudget } from './rich-markdown-diff-budget'

// Isolate edits inside large single-block hunks so word-diff stays sub-millisecond.
const LARGE_HUNK_WINDOW_THRESHOLD = 1024

export type BaseEdit<T> = {
  start: number
  end: number
  replacement: T
}

export type MergeEditsOps<T, Seq> = {
  baseLength: number
  isEqual: (a: T, b: T) => boolean
  emitBaseRange: (out: string[], from: number, to: number) => void
  emitReplacement: (out: string[], value: T) => void
  sliceBase: (from: number, to: number) => Seq
  applyCluster: (baseSlice: Seq, edits: BaseEdit<T>[], clusterStart: number) => string
  toText: (value: T) => string
  seqToText: (seq: Seq) => string
  resolveConflict: (baseSlice: string, oursSlice: string, theirsSlice: string) => string | null
}

/** Merge two sorted non-overlapping edit lists against a shared base sequence. */
export function mergeEdits<T, Seq>(
  oursEdits: BaseEdit<T>[],
  theirsEdits: BaseEdit<T>[],
  ops: MergeEditsOps<T, Seq>
): string | null {
  const out: string[] = []
  let basePos = 0
  let oi = 0
  let ti = 0

  while (oi < oursEdits.length || ti < theirsEdits.length) {
    const o = oursEdits[oi]
    const t = theirsEdits[ti]

    if (o && t && o.start === o.end && t.start === t.end && o.start === t.start) {
      const point = o.start
      ops.emitBaseRange(out, basePos, point)
      if (ops.isEqual(o.replacement, t.replacement)) {
        ops.emitReplacement(out, o.replacement)
      } else if (point === 0) {
        ops.emitReplacement(out, o.replacement)
        ops.emitReplacement(out, t.replacement)
      } else if (point === ops.baseLength) {
        ops.emitReplacement(out, t.replacement)
        ops.emitReplacement(out, o.replacement)
      } else {
        const resolved = ops.resolveConflict(
          '',
          ops.toText(o.replacement),
          ops.toText(t.replacement)
        )
        if (resolved === null) {
          return null
        }
        out.push(resolved)
      }
      basePos = point
      oi += 1
      ti += 1
      continue
    }

    if (
      !t ||
      (o && (o.end < t.start || (o.end === t.start && (o.start < o.end || t.start < t.end))))
    ) {
      ops.emitBaseRange(out, basePos, o.start)
      ops.emitReplacement(out, o.replacement)
      basePos = o.end
      oi += 1
      continue
    }

    if (!o || t.end < o.start || (t.end === o.start && (t.start < t.end || o.start < o.end))) {
      ops.emitBaseRange(out, basePos, t.start)
      ops.emitReplacement(out, t.replacement)
      basePos = t.end
      ti += 1
      continue
    }

    const clusterStart = Math.min(o.start, t.start)
    let clusterEnd = Math.max(o.end, t.end)
    let oiEnd = oi + 1
    let tiEnd = ti + 1
    let expanded = true
    while (expanded) {
      expanded = false
      while (oiEnd < oursEdits.length && oursEdits[oiEnd].start < clusterEnd) {
        clusterEnd = Math.max(clusterEnd, oursEdits[oiEnd].end)
        oiEnd += 1
        expanded = true
      }
      while (tiEnd < theirsEdits.length && theirsEdits[tiEnd].start < clusterEnd) {
        clusterEnd = Math.max(clusterEnd, theirsEdits[tiEnd].end)
        tiEnd += 1
        expanded = true
      }
    }

    const baseSlice = ops.sliceBase(clusterStart, clusterEnd)
    const oursSlice = ops.applyCluster(baseSlice, oursEdits.slice(oi, oiEnd), clusterStart)
    const theirsSlice = ops.applyCluster(baseSlice, theirsEdits.slice(ti, tiEnd), clusterStart)
    const resolved = ops.resolveConflict(ops.seqToText(baseSlice), oursSlice, theirsSlice)
    if (resolved === null) {
      return null
    }

    ops.emitBaseRange(out, basePos, clusterStart)
    out.push(resolved)
    basePos = clusterEnd
    oi = oiEnd
    ti = tiEnd
  }

  ops.emitBaseRange(out, basePos, ops.baseLength)
  return out.join('')
}

function commonPrefixSuffixLengths(a: string, b: string): { prefix: number; suffix: number } {
  const minLen = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix += 1
  }
  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
  ) {
    suffix += 1
  }
  return { prefix, suffix }
}

function changesToStringEdits(changes: ChangeObject<string>[], offset = 0): BaseEdit<string>[] {
  const edits: BaseEdit<string>[] = []
  let basePos = offset
  let i = 0
  while (i < changes.length) {
    const change = changes[i]
    if (!change.added && !change.removed) {
      basePos += change.value.length
      i += 1
      continue
    }
    const start = basePos
    let removedLen = 0
    let replacement = ''
    while (i < changes.length && (changes[i].added || changes[i].removed)) {
      if (changes[i].removed) {
        removedLen += changes[i].value.length
      } else if (changes[i].added) {
        replacement += changes[i].value
      }
      i += 1
    }
    edits.push({ start, end: start + removedLen, replacement })
    basePos += removedLen
  }
  return edits
}

function applyStringEdits(base: string, edits: BaseEdit<string>[], baseOffset: number): string {
  let out = ''
  let pos = 0
  for (const edit of edits) {
    const relStart = edit.start - baseOffset
    const relEnd = edit.end - baseOffset
    out += base.slice(pos, relStart) + edit.replacement
    pos = relEnd
  }
  return out + base.slice(pos)
}

function mergeStringEdits(
  base: string,
  oursEdits: BaseEdit<string>[],
  theirsEdits: BaseEdit<string>[],
  resolveConflict: (baseSlice: string, oursSlice: string, theirsSlice: string) => string | null
): string | null {
  return mergeEdits<string, string>(oursEdits, theirsEdits, {
    baseLength: base.length,
    isEqual: (a, b) => a === b,
    emitBaseRange: (out, from, to) => {
      out.push(base.slice(from, to))
    },
    emitReplacement: (out, value) => {
      out.push(value)
    },
    sliceBase: (from, to) => base.slice(from, to),
    applyCluster: applyStringEdits,
    toText: (value) => value,
    seqToText: (seq) => seq,
    resolveConflict
  })
}

function trimmedCharEdits(
  base: string,
  target: string,
  budget: DiffBudget
): BaseEdit<string>[] | null {
  if (base === target) {
    return []
  }
  const { prefix, suffix } = commonPrefixSuffixLengths(base, target)
  const midBase = base.slice(prefix, base.length - suffix)
  const midTarget = target.slice(prefix, target.length - suffix)
  if (midBase.length === 0 || midTarget.length === 0) {
    return [{ start: prefix, end: base.length - suffix, replacement: midTarget }]
  }
  const changes = diffWithinBudget(
    budget,
    Math.min(midBase.length, midTarget.length),
    (maxEditLength) => diffChars(midBase, midTarget, { maxEditLength })
  )
  return changes ? changesToStringEdits(changes, prefix) : null
}

function trimmedWordEdits(
  base: string,
  target: string,
  budget: DiffBudget
): BaseEdit<string>[] | null {
  if (base === target) {
    return []
  }
  let { prefix, suffix } = commonPrefixSuffixLengths(base, target)
  while (prefix > 0 && !/\s/.test(base[prefix - 1])) {
    prefix -= 1
  }
  const maxSuffix = Math.min(base.length, target.length) - prefix
  if (suffix > maxSuffix) {
    suffix = maxSuffix
  }
  while (suffix > 0 && !/\s/.test(base[base.length - suffix])) {
    suffix -= 1
  }
  const midBase = base.slice(prefix, base.length - suffix)
  const midTarget = target.slice(prefix, target.length - suffix)
  if (midBase.length === 0 || midTarget.length === 0) {
    return [{ start: prefix, end: base.length - suffix, replacement: midTarget }]
  }
  const shorterLength = Math.min(
    wordsWithSpaceDiff.tokenize(midBase).length,
    wordsWithSpaceDiff.tokenize(midTarget).length
  )
  const changes = diffWithinBudget(budget, shorterLength, (maxEditLength) =>
    diffWordsWithSpace(midBase, midTarget, { maxEditLength })
  )
  return changes ? changesToStringEdits(changes, prefix) : null
}

/** The same edits, with each insertion behind the text it could also stand in front of. */
function placeInsertionsLast(base: string, edits: BaseEdit<string>[]): BaseEdit<string>[] {
  return edits.map((edit, index) => {
    const { start, end, replacement } = edit
    if (start !== end || !replacement) {
      return edit
    }
    const limit = (edits[index + 1]?.start ?? base.length) - start
    let shift = 0
    while (shift < limit && base[start + shift] === replacement[shift % replacement.length]) {
      shift += 1
    }
    const turn = shift % replacement.length
    return {
      start: start + shift,
      end: start + shift,
      replacement: replacement.slice(turn) + replacement.slice(0, turn)
    }
  })
}

/** Whether theirs inserts text at the end of a line or table row where ours inserts text, too. */
function insertionsMeetAtLineEnd(
  base: string,
  oursFirst: BaseEdit<string>[],
  oursLast: BaseEdit<string>[],
  theirs: BaseEdit<string>[]
): boolean {
  let index = 0
  return theirs.some(({ start, end }) => {
    while (index < oursLast.length && oursLast[index].start < start) {
      index += 1
    }
    const ours = oursFirst.at(index)
    return (
      start > 0 &&
      start === end &&
      ours !== undefined &&
      ours.start === ours.end &&
      ours.start <= start &&
      /^[ \t|]*(?:\n|$)/.test(base.slice(start))
    )
  })
}

function mergeChars3Way(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget
): string | null {
  if (ours === base) {
    return theirs
  }
  if (theirs === base || ours === theirs) {
    return ours
  }
  const oursEdits = trimmedCharEdits(base, ours, budget)
  const theirsEdits = trimmedCharEdits(base, theirs, budget)
  if (!oursEdits || !theirsEdits) {
    return null
  }
  return mergeStringEdits(base, oursEdits, theirsEdits, (_b, _o, t) => t)
}

function mergeWords3WayDirect(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget,
  theirsFirst: boolean,
  onMeetAtLineEnd?: () => void
): string | null {
  if (ours === base) {
    return theirs
  }
  if (theirs === base || ours === theirs) {
    return ours
  }
  const oursEdits = trimmedWordEdits(base, ours, budget)
  const theirsEdits = trimmedWordEdits(base, theirs, budget)
  if (!oursEdits || !theirsEdits) {
    return null
  }
  const oursLast = placeInsertionsLast(base, oursEdits)
  if (theirsFirst) {
    return mergeStringEdits(base, oursLast, theirsEdits, (b, o, t) =>
      b === '' ? t + o : mergeChars3Way(b, o, t, budget)
    )
  }
  if (insertionsMeetAtLineEnd(base, oursEdits, oursLast, theirsEdits)) {
    onMeetAtLineEnd?.()
  }
  return mergeStringEdits(base, oursEdits, theirsEdits, (b, o, t) =>
    mergeChars3Way(b, o, t, budget)
  )
}

/** `theirsFirst` puts text that ours inserts behind text that theirs inserts at the same place. */
export function mergeWords3Way(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget,
  theirsFirst = false,
  onMeetAtLineEnd?: () => void
): string | null {
  if (ours === base) {
    return theirs
  }
  if (theirs === base || ours === theirs) {
    return ours
  }
  if (Math.max(base.length, ours.length) > LARGE_HUNK_WINDOW_THRESHOLD) {
    const theirsEdits = trimmedWordEdits(base, theirs, budget)
    if (!theirsEdits) {
      return null
    }
    const anchored = mergeLargeHunkWithAnchors(
      base,
      ours,
      theirsEdits,
      applyStringEdits,
      (b, o, t) => mergeWords3WayDirect(b, o, t, budget, theirsFirst, onMeetAtLineEnd)
    )
    if (anchored !== null) {
      return anchored
    }
  }
  return mergeWords3WayDirect(base, ours, theirs, budget, theirsFirst, onMeetAtLineEnd)
}
