import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorState, PluginKey, Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'

const EXACT_STEP_REMAP_LIMIT = 32
const CROSS_TR_REMAP_LIMIT = 1024
export const CELL_CHECKBOX_CLOSE_HISTORY_META = 'close-history'

type Range = [number, number]
type ScanCtx = {
  ranges: readonly Range[]
  anchors: readonly ResolvedPos[]
  checkboxType: ProseMirrorNode['type']
  invalid: Map<number, ProseMirrorNode>
  simple: boolean
}

export const isTableCellNode = (node: ProseMirrorNode | null | undefined): boolean =>
  node?.type.name === 'tableCell' || node?.type.name === 'tableHeader'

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
  const entries: { i: number; oS: number; oE: number; nS: number; nE: number }[] = []
  let monotonic = true
  for (let i = 0; i < maps.length; i += 1) {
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
  if (entries.length === 0 || maps.length === 1) {
    return entries.length === 0 ? [] : [[entries[0].nS, entries[0].nE]]
  }
  if (monotonic && entries.length === maps.length) {
    let desc = true
    let asc = true
    for (let i = 1; i < entries.length && (desc || asc); i += 1) {
      desc &&= entries[i].oE < entries[i - 1].nS
      asc &&= entries[i].oS > entries[i - 1].nE
    }
    if (desc) {
      let suffixDelta = 0
      return entries.reduceRight<Range[]>((acc, e) => {
        acc.push([e.nS + suffixDelta, e.nE + suffixDelta])
        suffixDelta += e.nE - e.nS - (e.oE - e.oS)
        return acc
      }, [])
    }
    if (asc) {
      return entries.map((e): Range => [e.nS, e.nE])
    }
  }
  if (maps.length <= EXACT_STEP_REMAP_LIMIT) {
    return entries.map((e): Range => {
      const rest = tr.mapping.slice(e.i + 1)
      return [rest.map(e.nS, -1), rest.map(e.nE, 1)]
    })
  }
  // O(steps) fallback for large non-monotonic transactions: sweep one bounding span forward.
  let minFrom = Infinity
  let maxTo = -1
  for (let i = 0, ei = 0; i < maps.length; i += 1) {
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

function collectRanges(
  trs: readonly Transaction[],
  doc: ProseMirrorNode,
  checkboxType: ProseMirrorNode['type'],
  skipMetaKey: PluginKey
): { ranges: Range[]; simple: boolean; shouldCloseHistory: boolean } {
  const maxPos = doc.content.size
  const ranges: Range[] = []
  let remainingMaps = trs.reduce((sum, tr) => sum + tr.mapping.maps.length, 0)
  let simple = true
  let shouldCloseHistory = false
  let leadingInserts = 0
  for (let i = 0; i < trs.length; i += 1) {
    const tr = trs[i]
    remainingMaps -= tr.mapping.maps.length
    if (!tr.docChanged) {
      continue
    }
    const skipMeta: unknown = tr.getMeta(skipMetaKey)
    if (skipMeta) {
      if (skipMeta === CELL_CHECKBOX_CLOSE_HISTORY_META) {
        shouldCloseHistory = true
      }
      continue
    }
    if (simple) {
      simple = tr.steps.every((s, stepIndex) => {
        if (!(s instanceof ReplaceStep) || s.slice.openStart || s.slice.openEnd) {
          return false
        }
        const preDoc = tr.docs[stepIndex]
        if (!preDoc) {
          return false
        }
        const $from = preDoc.resolve(s.from)
        const $to = s.to === s.from ? $from : preDoc.resolve(s.to)
        if (!$from.sameParent($to) || !$from.parent.inlineContent) {
          return false
        }
        const { content } = s.slice
        for (let c = 0; c < content.childCount; c += 1) {
          const child = content.child(c)
          if (!child.isInline || !child.isLeaf || child.type === checkboxType) {
            return false
          }
        }
        if (content.childCount > 0) {
          if (leadingInserts > 0) {
            return false
          }
          if (
            s.to === s.from &&
            $from.parentOffset === 0 &&
            $from.parent.firstChild?.type === checkboxType
          ) {
            if (content.childCount > 1) {
              return false
            }
            leadingInserts = 1
          }
        }
        return true
      })
    }
    const trRanges = collectTransactionChangedRanges(tr)
    if (trRanges.length === 0) {
      continue
    }
    const toMap =
      remainingMaps > 0 && trRanges.length * remainingMaps > CROSS_TR_REMAP_LIMIT
        ? [trRanges.reduce(([a, b], [f, t]): Range => [Math.min(a, f), Math.max(b, t)])]
        : trRanges
    for (let [from, to] of toMap) {
      for (let next = i + 1; next < trs.length; next += 1) {
        from = trs[next].mapping.map(from, -1)
        to = trs[next].mapping.map(to, 1)
      }
      const clampedFrom = Math.max(0, Math.min(from, maxPos))
      ranges.push([clampedFrom, Math.max(clampedFrom, Math.min(to, maxPos))])
    }
  }
  if (ranges.length <= 1) {
    return { ranges, simple, shouldCloseHistory }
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
  return { ranges: merged, simple, shouldCloseHistory }
}

function handleLeaf(
  node: ProseMirrorNode,
  start: number,
  firstInCell: boolean,
  ctx: ScanCtx,
  leadingOnly = false
): boolean {
  if (node.type === ctx.checkboxType) {
    ctx.invalid.set(start - 1, node)
    return true
  }
  if (node.type.name === 'codeBlock' || node.childCount === 0) {
    return true
  }
  if (!node.inlineContent) {
    return false
  }
  const valid = firstInCell && node.type.name === 'paragraph'
  if (leadingOnly) {
    const first = node.child(0)
    const second = first.type !== ctx.checkboxType && node.childCount > 1 ? node.child(1) : null
    if (first.type === ctx.checkboxType && !valid) {
      ctx.invalid.set(start, first)
    } else if (second?.type === ctx.checkboxType) {
      ctx.invalid.set(start + first.nodeSize, second)
    }
    return true
  }
  node.forEach((child, offset) => {
    if (child.type === ctx.checkboxType && !(valid && offset === 0)) {
      ctx.invalid.set(start + offset, child)
    }
  })
  return true
}

function scanSubtree(node: ProseMirrorNode, start: number, first: boolean, ctx: ScanCtx): void {
  if (handleLeaf(node, start, first, ctx)) {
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
  for (const $a of anchors) {
    if ($a.depth > depth && $a.start(depth) === start) {
      consider($a.index(depth), $a.before(depth + 1))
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
  if (rStart >= rEnd) {
    return
  }
  const end = start + node.content.size
  const lead = ctx.simple && ctx.ranges[rStart][0] >= start && ctx.ranges[rEnd - 1][1] <= end
  if (handleLeaf(node, start, firstInCell, ctx, lead)) {
    return
  }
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
  trs: readonly Transaction[],
  newState: EditorState,
  checkboxType: ProseMirrorNode['type'],
  skipMetaKey: PluginKey
): { invalid: Map<number, ProseMirrorNode>; shouldCloseHistory: boolean } {
  const invalid = new Map<number, ProseMirrorNode>()
  const { ranges, simple, shouldCloseHistory } = collectRanges(
    trs,
    newState.doc,
    checkboxType,
    skipMetaKey
  )
  if (ranges.length === 0) {
    return { invalid, shouldCloseHistory }
  }
  const { $from, $to } = newState.selection
  const anchors = $from.pos === $to.pos ? [$from] : [$from, $to]
  const ctx: ScanCtx = { ranges, anchors, checkboxType, invalid, simple }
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
    handleLeaf($hit.parent, $hit.start($hit.depth), isFirstParagraphInTableCell($hit), ctx, simple)
  } else {
    scanRanges(newState.doc, 0, 0, 0, ranges.length, ctx)
  }
  return { invalid, shouldCloseHistory }
}
