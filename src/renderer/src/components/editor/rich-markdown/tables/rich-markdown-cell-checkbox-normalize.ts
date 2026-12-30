import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorState, PluginKey, Transaction } from '@tiptap/pm/state'

const EXACT_STEP_REMAP_LIMIT = 32
const CROSS_TR_REMAP_LIMIT = 1024

type StepChangeEntry = {
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
  delta: number
}

type CheckboxScanContext = {
  ranges: readonly [number, number][]
  anchors: readonly ResolvedPos[]
  checkboxType: ProseMirrorNode['type']
  invalidNodes: Map<number, ProseMirrorNode>
}

export function isTableCellNode(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === 'tableCell' || node?.type.name === 'tableHeader'
}

function collectTransactionChangedRanges(tr: Transaction): [number, number][] {
  const maps = tr.mapping.maps
  const mapCount = maps.length
  if (mapCount === 0) {
    return []
  }

  const entries: StepChangeEntry[] = []
  let canUseMonotonicFastPath = true
  for (let i = 0; i < mapCount; i += 1) {
    let minOldStart = Infinity
    let maxOldEnd = -1
    let minNewStart = Infinity
    let maxNewEnd = -1
    let rangeCount = 0
    maps[i].forEach((oldStart, oldEnd, newStart, newEnd) => {
      rangeCount += 1
      if (oldStart < minOldStart) {
        minOldStart = oldStart
      }
      if (oldEnd > maxOldEnd) {
        maxOldEnd = oldEnd
      }
      if (newStart < minNewStart) {
        minNewStart = newStart
      }
      if (newEnd > maxNewEnd) {
        maxNewEnd = newEnd
      }
    })
    if (rangeCount === 0) {
      canUseMonotonicFastPath = false
      continue
    }
    if (rangeCount > 1) {
      canUseMonotonicFastPath = false
    }
    entries.push({
      oldStart: minOldStart,
      oldEnd: maxOldEnd,
      newStart: minNewStart,
      newEnd: maxNewEnd,
      delta: maxNewEnd - minNewStart - (maxOldEnd - minOldStart)
    })
  }

  if (entries.length === 0) {
    return []
  }
  if (mapCount === 1) {
    return [[entries[0].newStart, entries[0].newEnd]]
  }

  if (canUseMonotonicFastPath && entries.length === mapCount) {
    let strictlyDescending = true
    let strictlyAscending = true
    for (let i = 1; i < entries.length; i += 1) {
      if (entries[i].oldEnd >= entries[i - 1].newStart) {
        strictlyDescending = false
      }
      if (entries[i].oldStart <= entries[i - 1].newEnd) {
        strictlyAscending = false
      }
      if (!strictlyDescending && !strictlyAscending) {
        break
      }
    }
    if (strictlyDescending) {
      const ranges: [number, number][] = []
      let suffixDelta = 0
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        ranges.push([entries[i].newStart + suffixDelta, entries[i].newEnd + suffixDelta])
        suffixDelta += entries[i].delta
      }
      return ranges
    }
    if (strictlyAscending) {
      return entries.map((entry): [number, number] => [entry.newStart, entry.newEnd])
    }
  }

  if (mapCount <= EXACT_STEP_REMAP_LIMIT) {
    const ranges: [number, number][] = []
    for (let stepIndex = 0; stepIndex < mapCount; stepIndex += 1) {
      let minNewStart = Infinity
      let maxNewEnd = -1
      maps[stepIndex].forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        if (newStart < minNewStart) {
          minNewStart = newStart
        }
        if (newEnd > maxNewEnd) {
          maxNewEnd = newEnd
        }
      })
      if (maxNewEnd < 0) {
        continue
      }
      const rest = tr.mapping.slice(stepIndex + 1)
      ranges.push([rest.map(minNewStart, -1), rest.map(maxNewEnd, 1)])
    }
    return ranges
  }

  // O(steps) fallback for large non-monotonic transactions: sweep one bounding span forward.
  let minFrom = Infinity
  let maxTo = -1
  for (let stepIndex = 0; stepIndex < mapCount; stepIndex += 1) {
    const stepMap = maps[stepIndex]
    if (maxTo >= 0) {
      minFrom = stepMap.map(minFrom, -1)
      maxTo = stepMap.map(maxTo, 1)
    }
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      if (newStart < minFrom) {
        minFrom = newStart
      }
      if (newEnd > maxTo) {
        maxTo = newEnd
      }
    })
  }
  return maxTo >= 0 ? [[minFrom, maxTo]] : []
}

function collectNormalizedChangedRanges(
  transactions: readonly Transaction[],
  doc: ProseMirrorNode,
  skipMetaKey: PluginKey
): [number, number][] {
  const maxPos = doc.content.size
  const ranges: [number, number][] = []
  for (let trIndex = 0; trIndex < transactions.length; trIndex += 1) {
    const tr = transactions[trIndex]
    if (!tr.docChanged || tr.getMeta(skipMetaKey) === true) {
      continue
    }
    const trRanges = collectTransactionChangedRanges(tr)
    if (trRanges.length === 0) {
      continue
    }
    if (trIndex + 1 < transactions.length) {
      let remainingMaps = 0
      for (let nextTr = trIndex + 1; nextTr < transactions.length; nextTr += 1) {
        remainingMaps += transactions[nextTr].mapping.maps.length
      }
      if (trRanges.length * remainingMaps > CROSS_TR_REMAP_LIMIT) {
        let minFrom = Infinity
        let maxTo = -1
        for (const [from, to] of trRanges) {
          if (from < minFrom) {
            minFrom = from
          }
          if (to > maxTo) {
            maxTo = to
          }
        }
        for (let nextTr = trIndex + 1; nextTr < transactions.length; nextTr += 1) {
          minFrom = transactions[nextTr].mapping.map(minFrom, -1)
          maxTo = transactions[nextTr].mapping.map(maxTo, 1)
        }
        const clampedFrom = Math.max(0, Math.min(minFrom, maxPos))
        const clampedTo = Math.max(clampedFrom, Math.min(maxTo, maxPos))
        ranges.push([clampedFrom, clampedTo])
        continue
      }
      for (const [rawFrom, rawTo] of trRanges) {
        let from = rawFrom
        let to = rawTo
        for (let nextTr = trIndex + 1; nextTr < transactions.length; nextTr += 1) {
          from = transactions[nextTr].mapping.map(from, -1)
          to = transactions[nextTr].mapping.map(to, 1)
        }
        const clampedFrom = Math.max(0, Math.min(from, maxPos))
        const clampedTo = Math.max(clampedFrom, Math.min(to, maxPos))
        ranges.push([clampedFrom, clampedTo])
      }
      continue
    }
    for (const [rawFrom, rawTo] of trRanges) {
      const clampedFrom = Math.max(0, Math.min(rawFrom, maxPos))
      const clampedTo = Math.max(clampedFrom, Math.min(rawTo, maxPos))
      ranges.push([clampedFrom, clampedTo])
    }
  }
  if (ranges.length <= 1) {
    return ranges
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = [ranges[0]]
  for (let i = 1; i < ranges.length; i += 1) {
    const prev = merged.at(-1)!
    const next = ranges[i]
    if (next[0] <= prev[1]) {
      if (next[1] > prev[1]) {
        prev[1] = next[1]
      }
    } else {
      merged.push(next)
    }
  }
  return merged
}

function inspectTextblockForInvalidCheckboxes(
  block: ProseMirrorNode,
  contentStart: number,
  isValidHost: boolean,
  checkboxType: ProseMirrorNode['type'],
  invalidNodes: Map<number, ProseMirrorNode>
): void {
  if (block.type.name === 'codeBlock' || block.childCount === 0) {
    return
  }
  block.forEach((child, offset) => {
    if (child.type === checkboxType && !(isValidHost && offset === 0)) {
      invalidNodes.set(contentStart + offset, child)
    }
  })
}

function scanSubtreeForInvalidCheckboxes(
  node: ProseMirrorNode,
  contentStart: number,
  parentIsTableCellFirstChild: boolean,
  ctx: CheckboxScanContext
): void {
  if (node.type.name === 'codeBlock' || node.childCount === 0) {
    return
  }
  if (node.inlineContent) {
    inspectTextblockForInvalidCheckboxes(
      node,
      contentStart,
      parentIsTableCellFirstChild && node.type.name === 'paragraph',
      ctx.checkboxType,
      ctx.invalidNodes
    )
    return
  }
  const isCell = isTableCellNode(node)
  let childPos = contentStart
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i)
    if (child.type === ctx.checkboxType) {
      ctx.invalidNodes.set(childPos, child)
    } else if (child.childCount > 0) {
      scanSubtreeForInvalidCheckboxes(child, childPos + 1, isCell && i === 0, ctx)
    }
    childPos += child.nodeSize
  }
}

function locateChildForPos(
  container: ProseMirrorNode,
  contentStart: number,
  contentEnd: number,
  containerDepth: number,
  target: number,
  anchors: readonly ResolvedPos[]
): { childIdx: number; childPos: number } {
  let childIdx = 0
  let childPos = contentStart
  let bestDist = Math.abs(target - contentStart)

  const endDist = Math.abs(contentEnd - target)
  if (endDist < bestDist) {
    childIdx = container.childCount
    childPos = contentEnd
    bestDist = endDist
  }

  for (const $anchor of anchors) {
    if ($anchor.depth > containerDepth && $anchor.start(containerDepth) === contentStart) {
      const anchorPos = $anchor.before(containerDepth + 1)
      const dist = Math.abs(target - anchorPos)
      if (dist < bestDist) {
        childIdx = $anchor.index(containerDepth)
        childPos = anchorPos
        bestDist = dist
      }
    }
  }

  while (childIdx > 0 && childPos > target) {
    childIdx -= 1
    childPos -= container.child(childIdx).nodeSize
  }
  while (childIdx < container.childCount) {
    const size = container.child(childIdx).nodeSize
    if (childPos + size > target) {
      break
    }
    childPos += size
    childIdx += 1
  }
  return { childIdx, childPos }
}

function scanRangesInContainer(
  container: ProseMirrorNode,
  contentStart: number,
  containerDepth: number,
  parentIsTableCellFirstChild: boolean,
  rangeStartIdx: number,
  rangeEndIdx: number,
  ctx: CheckboxScanContext
): void {
  if (
    rangeStartIdx >= rangeEndIdx ||
    container.type.name === 'codeBlock' ||
    container.childCount === 0
  ) {
    return
  }
  if (container.inlineContent) {
    inspectTextblockForInvalidCheckboxes(
      container,
      contentStart,
      parentIsTableCellFirstChild && container.type.name === 'paragraph',
      ctx.checkboxType,
      ctx.invalidNodes
    )
    return
  }

  const contentEnd = contentStart + container.content.size
  const isCell = isTableCellNode(container)
  let { childIdx, childPos } = locateChildForPos(
    container,
    contentStart,
    contentEnd,
    containerDepth,
    ctx.ranges[rangeStartIdx][0],
    ctx.anchors
  )

  if (isCell) {
    const lastRangeEnd = ctx.ranges[rangeEndIdx - 1][1]
    if (
      childIdx === 0 &&
      childIdx < container.childCount &&
      lastRangeEnd < childPos + container.child(0).nodeSize
    ) {
      const child = container.child(0)
      if (child.type === ctx.checkboxType) {
        ctx.invalidNodes.set(childPos, child)
      } else if (child.childCount > 0) {
        scanRangesInContainer(
          child,
          childPos + 1,
          containerDepth + 1,
          true,
          rangeStartIdx,
          rangeEndIdx,
          ctx
        )
      }
      return
    }
    while (childIdx < container.childCount) {
      const child = container.child(childIdx)
      if (child.type === ctx.checkboxType) {
        ctx.invalidNodes.set(childPos, child)
      } else if (child.childCount > 0) {
        scanSubtreeForInvalidCheckboxes(child, childPos + 1, childIdx === 0, ctx)
      }
      childPos += child.nodeSize
      childIdx += 1
    }
    return
  }

  let r = rangeStartIdx
  while (r < rangeEndIdx && childIdx < container.childCount) {
    const [rangeFrom, rangeTo] = ctx.ranges[r]
    if (rangeFrom > childPos && contentEnd - rangeFrom < rangeFrom - childPos) {
      const next = locateChildForPos(
        container,
        contentStart,
        contentEnd,
        containerDepth,
        rangeFrom,
        ctx.anchors
      )
      if (next.childIdx > childIdx) {
        childIdx = next.childIdx
        childPos = next.childPos
      }
      if (childIdx >= container.childCount) {
        break
      }
    }

    const child = container.child(childIdx)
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
    while (subEnd < rangeEndIdx) {
      const [nextFrom, nextTo] = ctx.ranges[subEnd]
      if (nextFrom >= childEnd) {
        break
      }
      if (nextFrom <= childPos && nextTo >= childEnd) {
        fullyCovered = true
      }
      subEnd += 1
    }

    if (child.type === ctx.checkboxType) {
      ctx.invalidNodes.set(childPos, child)
    } else if (child.childCount > 0) {
      if (fullyCovered) {
        scanSubtreeForInvalidCheckboxes(child, childPos + 1, false, ctx)
      } else {
        scanRangesInContainer(child, childPos + 1, containerDepth + 1, false, r, subEnd, ctx)
      }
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
  const invalidNodes = new Map<number, ProseMirrorNode>()
  const ranges = collectNormalizedChangedRanges(transactions, newState.doc, skipMetaKey)
  if (ranges.length === 0) {
    return invalidNodes
  }
  const { $from: $selFrom, $to: $selTo } = newState.selection
  const anchors = $selFrom.pos === $selTo.pos ? [$selFrom] : [$selFrom, $selTo]
  if (ranges.length === 1) {
    const [from, to] = ranges[0]
    for (const $anchor of anchors) {
      if (
        $anchor.depth >= 1 &&
        $anchor.parent.inlineContent &&
        from >= $anchor.start($anchor.depth) &&
        to <= $anchor.end($anchor.depth)
      ) {
        const isValidHost =
          $anchor.depth >= 2 &&
          $anchor.parent.type.name === 'paragraph' &&
          isTableCellNode($anchor.node($anchor.depth - 1)) &&
          $anchor.index($anchor.depth - 1) === 0
        inspectTextblockForInvalidCheckboxes(
          $anchor.parent,
          $anchor.start($anchor.depth),
          isValidHost,
          checkboxType,
          invalidNodes
        )
        return invalidNodes
      }
    }
  }
  scanRangesInContainer(newState.doc, 0, 0, false, 0, ranges.length, {
    ranges,
    anchors,
    checkboxType,
    invalidNodes
  })
  return invalidNodes
}
