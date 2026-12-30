import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorState, PluginKey, Transaction } from '@tiptap/pm/state'

const EXACT_STEP_REMAP_LIMIT = 32
const CROSS_TR_REMAP_LIMIT = 1024

type Range = [number, number]
type ScanCtx = {
  ranges: readonly Range[]
  anchors: readonly ResolvedPos[]
  checkboxType: ProseMirrorNode['type']
  invalid: Map<number, ProseMirrorNode>
}

export function isTableCellNode(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === 'tableCell' || node?.type.name === 'tableHeader'
}

export function isFirstParagraphInTableCell($pos: ResolvedPos): boolean {
  return (
    $pos.depth >= 2 &&
    $pos.parent.type.name === 'paragraph' &&
    isTableCellNode($pos.node($pos.depth - 1)) &&
    $pos.index($pos.depth - 1) === 0
  )
}

function collectTransactionChangedRanges(tr: Transaction): Range[] {
  const { maps } = tr.mapping
  const mapCount = maps.length
  const entries: { i: number; oS: number; oE: number; nS: number; nE: number }[] = []
  let monotonic = true
  for (let i = 0; i < mapCount; i += 1) {
    let oS = Infinity
    let oE = -1
    let nS = Infinity
    let nE = -1
    let count = 0
    maps[i].forEach((oldStart, oldEnd, newStart, newEnd) => {
      count += 1
      oS = Math.min(oS, oldStart)
      oE = Math.max(oE, oldEnd)
      nS = Math.min(nS, newStart)
      nE = Math.max(nE, newEnd)
    })
    monotonic &&= count === 1
    if (count > 0) {
      entries.push({ i, oS, oE, nS, nE })
    }
  }
  if (entries.length === 0 || mapCount === 1) {
    return entries.length === 0 ? [] : [[entries[0].nS, entries[0].nE]]
  }

  if (monotonic && entries.length === mapCount) {
    let desc = true
    let asc = true
    for (let i = 1; i < entries.length && (desc || asc); i += 1) {
      desc &&= entries[i].oE < entries[i - 1].nS
      asc &&= entries[i].oS > entries[i - 1].nE
    }
    if (desc) {
      const ranges: Range[] = []
      let suffixDelta = 0
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const e = entries[i]
        ranges.push([e.nS + suffixDelta, e.nE + suffixDelta])
        suffixDelta += e.nE - e.nS - (e.oE - e.oS)
      }
      return ranges
    }
    if (asc) {
      return entries.map((e): Range => [e.nS, e.nE])
    }
  }

  if (mapCount <= EXACT_STEP_REMAP_LIMIT) {
    return entries.map((e): Range => {
      const rest = tr.mapping.slice(e.i + 1)
      return [rest.map(e.nS, -1), rest.map(e.nE, 1)]
    })
  }

  // O(steps) fallback for large non-monotonic transactions: sweep one bounding span forward.
  let minFrom = Infinity
  let maxTo = -1
  for (let i = 0, ei = 0; i < mapCount; i += 1) {
    if (maxTo >= 0) {
      minFrom = maps[i].map(minFrom, -1)
      maxTo = maps[i].map(maxTo, 1)
    }
    if (ei < entries.length && entries[ei].i === i) {
      minFrom = Math.min(minFrom, entries[ei].nS)
      maxTo = Math.max(maxTo, entries[ei].nE)
      ei += 1
    }
  }
  return maxTo >= 0 ? [[minFrom, maxTo]] : []
}

function collectNormalizedChangedRanges(
  transactions: readonly Transaction[],
  doc: ProseMirrorNode,
  skipMetaKey: PluginKey
): Range[] {
  const maxPos = doc.content.size
  const ranges: Range[] = []
  for (let i = 0; i < transactions.length; i += 1) {
    const tr = transactions[i]
    const trRanges =
      tr.docChanged && tr.getMeta(skipMetaKey) !== true ? collectTransactionChangedRanges(tr) : []
    if (trRanges.length === 0) {
      continue
    }
    let remainingMaps = 0
    for (let next = i + 1; next < transactions.length; next += 1) {
      remainingMaps += transactions[next].mapping.maps.length
    }
    let toMap = trRanges
    if (remainingMaps > 0 && trRanges.length * remainingMaps > CROSS_TR_REMAP_LIMIT) {
      toMap = [
        trRanges.reduce<Range>(
          ([minF, maxT], [f, t]) => [Math.min(minF, f), Math.max(maxT, t)],
          [Infinity, -1]
        )
      ]
    }
    for (let [from, to] of toMap) {
      for (let next = i + 1; next < transactions.length; next += 1) {
        from = transactions[next].mapping.map(from, -1)
        to = transactions[next].mapping.map(to, 1)
      }
      const clampedFrom = Math.max(0, Math.min(from, maxPos))
      ranges.push([clampedFrom, Math.max(clampedFrom, Math.min(to, maxPos))])
    }
  }

  if (ranges.length <= 1) {
    return ranges
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Range[] = [ranges[0]]
  for (let i = 1; i < ranges.length; i += 1) {
    const prev = merged.at(-1)!
    const next = ranges[i]
    if (next[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], next[1])
    } else {
      merged.push(next)
    }
  }
  return merged
}

function handleLeaf(
  node: ProseMirrorNode,
  start: number,
  firstInCell: boolean,
  ctx: ScanCtx
): boolean {
  if (node.type === ctx.checkboxType) {
    ctx.invalid.set(start - 1, node)
    return true
  }
  if (node.type.name === 'codeBlock' || node.childCount === 0) {
    return true
  }
  if (node.inlineContent) {
    const valid = firstInCell && node.type.name === 'paragraph'
    node.forEach((child, offset) => {
      if (child.type === ctx.checkboxType && !(valid && offset === 0)) {
        ctx.invalid.set(start + offset, child)
      }
    })
    return true
  }
  return false
}

function scanSubtree(
  node: ProseMirrorNode,
  start: number,
  firstInCell: boolean,
  ctx: ScanCtx
): void {
  if (handleLeaf(node, start, firstInCell, ctx)) {
    return
  }
  const isCell = isTableCellNode(node)
  node.forEach((child, offset, i) => scanSubtree(child, start + offset + 1, isCell && i === 0, ctx))
}

function locateChild(
  node: ProseMirrorNode,
  start: number,
  depth: number,
  target: number,
  anchors: readonly ResolvedPos[]
): { childIdx: number; childPos: number } {
  let childIdx = 0
  let childPos = start
  let bestDist = Math.abs(target - start)
  const consider = (idx: number, pos: number): void => {
    const dist = Math.abs(target - pos)
    if (dist < bestDist) {
      childIdx = idx
      childPos = pos
      bestDist = dist
    }
  }
  consider(node.childCount, start + node.content.size)
  for (const $anchor of anchors) {
    if ($anchor.depth > depth && $anchor.start(depth) === start) {
      consider($anchor.index(depth), $anchor.before(depth + 1))
    }
  }
  while (childIdx > 0 && childPos > target) {
    childIdx -= 1
    childPos -= node.child(childIdx).nodeSize
  }
  while (childIdx < node.childCount && childPos + node.child(childIdx).nodeSize <= target) {
    childPos += node.child(childIdx).nodeSize
    childIdx += 1
  }
  return { childIdx, childPos }
}

function scanRanges(
  node: ProseMirrorNode,
  start: number,
  depth: number,
  rStart: number,
  rEnd: number,
  ctx: ScanCtx,
  firstInCell = false
): void {
  if (rStart >= rEnd || handleLeaf(node, start, firstInCell, ctx)) {
    return
  }
  const end = start + node.content.size
  let { childIdx, childPos } = locateChild(node, start, depth, ctx.ranges[rStart][0], ctx.anchors)

  if (isTableCellNode(node)) {
    if (childIdx === 0 && ctx.ranges[rEnd - 1][1] < childPos + node.child(0).nodeSize) {
      return scanRanges(node.child(0), childPos + 1, depth + 1, rStart, rEnd, ctx, true)
    }
    for (; childIdx < node.childCount; childIdx += 1) {
      const child = node.child(childIdx)
      scanSubtree(child, childPos + 1, childIdx === 0, ctx)
      childPos += child.nodeSize
    }
    return
  }

  let r = rStart
  while (r < rEnd && childIdx < node.childCount) {
    const [rangeFrom, rangeTo] = ctx.ranges[r]
    if (rangeFrom > childPos && end - rangeFrom < rangeFrom - childPos) {
      const next = locateChild(node, start, depth, rangeFrom, ctx.anchors)
      if (next.childIdx > childIdx) {
        ;({ childIdx, childPos } = next)
        if (childIdx >= node.childCount) {
          break
        }
      }
    }
    const child = node.child(childIdx)
    const childEnd = childPos + child.nodeSize
    if (rangeTo < childPos || (rangeTo === childPos && rangeFrom < rangeTo)) {
      r += 1
      continue
    }
    if (rangeFrom >= childEnd) {
      childPos = childEnd
      childIdx += 1
      continue
    }
    let subEnd = r + 1
    let fullyCovered = rangeFrom <= childPos && rangeTo >= childEnd
    while (subEnd < rEnd && ctx.ranges[subEnd][0] < childEnd) {
      fullyCovered ||= ctx.ranges[subEnd][0] <= childPos && ctx.ranges[subEnd][1] >= childEnd
      subEnd += 1
    }
    if (fullyCovered) {
      scanSubtree(child, childPos + 1, false, ctx)
    } else {
      scanRanges(child, childPos + 1, depth + 1, r, subEnd, ctx)
    }
    childPos = childEnd
    childIdx += 1
    while (r < subEnd && ctx.ranges[r][1] <= childEnd) {
      r += 1
    }
  }
}

export function findInvalidCellCheckboxesInTransactions(
  transactions: readonly Transaction[],
  newState: EditorState,
  checkboxType: ProseMirrorNode['type'],
  skipMetaKey: PluginKey
): Map<number, ProseMirrorNode> {
  const invalid = new Map<number, ProseMirrorNode>()
  const ranges = collectNormalizedChangedRanges(transactions, newState.doc, skipMetaKey)
  if (ranges.length === 0) {
    return invalid
  }
  const { $from, $to } = newState.selection
  const anchors = $from.pos === $to.pos ? [$from] : [$from, $to]
  const ctx: ScanCtx = { ranges, anchors, checkboxType, invalid }
  const $hit =
    ranges.length === 1
      ? anchors.find(
          ($a) =>
            $a.depth >= 1 &&
            $a.parent.inlineContent &&
            ranges[0][0] >= $a.start($a.depth) &&
            ranges[0][1] <= $a.end($a.depth)
        )
      : undefined
  if ($hit) {
    handleLeaf($hit.parent, $hit.start($hit.depth), isFirstParagraphInTableCell($hit), ctx)
  } else {
    scanRanges(newState.doc, 0, 0, 0, ranges.length, ctx)
  }
  return invalid
}
