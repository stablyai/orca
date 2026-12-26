import type { BaseEdit } from './rich-markdown-three-way-merge'

function findAnchorInOurs(
  base: string,
  ours: string,
  basePos: number,
  direction: 'left' | 'right',
  minOursPos: number,
  maxOursPos: number,
  expectedOursPos: number
): { baseIdx: number; oursIdx: number } | null {
  const anchorLen = 16
  const maxScan = 512
  const searchRadius = 2048

  for (let offset = 0; offset <= maxScan; offset += 8) {
    const bIdx = direction === 'left' ? basePos - anchorLen - offset : basePos + offset
    if (bIdx < 0 || bIdx + anchorLen > base.length) {
      break
    }
    const needle = base.slice(bIdx, bIdx + anchorLen)
    const winStart = Math.max(minOursPos, expectedOursPos - searchRadius)
    const winEnd = Math.min(maxOursPos, expectedOursPos + searchRadius)
    if (winEnd - winStart < anchorLen) {
      continue
    }

    const found = ours.indexOf(needle, winStart)
    if (found === -1 || found + anchorLen > winEnd) {
      continue
    }
    const repeat = ours.indexOf(needle, found + 1)
    const repeatsInOurs = repeat !== -1 && repeat + anchorLen <= winEnd
    // Why base too: when `ours` deleted one copy of a repeated text, the copy left looks unique.
    if (repeatsInOurs || base.indexOf(needle) !== bIdx || base.includes(needle, bIdx + 1)) {
      continue
    }
    return {
      baseIdx: direction === 'left' ? bIdx : bIdx + anchorLen,
      oursIdx: direction === 'left' ? found : found + anchorLen
    }
  }
  return null
}

/** Isolate edits inside large single-block hunks between exact anchors in `ours`. */
export function mergeLargeHunkWithAnchors(
  base: string,
  ours: string,
  theirsEdits: BaseEdit<string>[],
  applyCluster: (baseSlice: string, edits: BaseEdit<string>[], baseOffset: number) => string,
  mergeWindow: (baseWin: string, oursWin: string, theirsWin: string) => string | null
): string | null {
  if (theirsEdits.length === 0) {
    return ours
  }
  if (theirsEdits.length > 32) {
    return null
  }

  const out: string[] = []
  let oursCursor = 0
  let baseCursor = 0
  let drift = 0
  let i = 0

  while (i < theirsEdits.length) {
    const first = theirsEdits[i]
    const leftAnchor =
      first.start === 0
        ? { baseIdx: 0, oursIdx: 0 }
        : findAnchorInOurs(
            base,
            ours,
            first.start,
            'left',
            oursCursor,
            ours.length,
            first.start + drift
          )
    if (!leftAnchor || leftAnchor.oursIdx < oursCursor || leftAnchor.baseIdx < baseCursor) {
      return null
    }

    let j = i
    let rightAnchor: { baseIdx: number; oursIdx: number } | null = null
    while (j < theirsEdits.length) {
      const cur = theirsEdits[j]
      if (cur.end === base.length) {
        rightAnchor = { baseIdx: base.length, oursIdx: ours.length }
        break
      }
      const next = theirsEdits[j + 1]
      if (next && next.start - cur.end < 128) {
        j += 1
        continue
      }
      rightAnchor = findAnchorInOurs(
        base,
        ours,
        cur.end,
        'right',
        leftAnchor.oursIdx,
        ours.length,
        cur.end + drift
      )
      // An anchor past the next edit's start would span that edit without applying it.
      if (rightAnchor && !(next && next.start < rightAnchor.baseIdx)) {
        break
      }
      j += 1
    }
    if (!rightAnchor || rightAnchor.oursIdx < leftAnchor.oursIdx) {
      return null
    }

    const baseWin = base.slice(leftAnchor.baseIdx, rightAnchor.baseIdx)
    const oursWin = ours.slice(leftAnchor.oursIdx, rightAnchor.oursIdx)
    const theirsWin = applyCluster(baseWin, theirsEdits.slice(i, j + 1), leftAnchor.baseIdx)
    const mergedWin = mergeWindow(baseWin, oursWin, theirsWin)
    if (mergedWin === null) {
      return null
    }

    out.push(ours.slice(oursCursor, leftAnchor.oursIdx), mergedWin)
    oursCursor = rightAnchor.oursIdx
    baseCursor = rightAnchor.baseIdx
    drift = rightAnchor.oursIdx - rightAnchor.baseIdx
    i = j + 1
  }

  out.push(ours.slice(oursCursor))
  return out.join('')
}
