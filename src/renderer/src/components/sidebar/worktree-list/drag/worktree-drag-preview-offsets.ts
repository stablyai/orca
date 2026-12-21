import { moveWorktreeIdsWithinGroup } from './worktree-manual-order'

export type WorktreeDragPreviewRect = {
  worktreeId: string
  groupIndex: number
  top: number
  bottom: number
  layoutBottom?: number
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function getFallbackStride(rects: readonly WorktreeDragPreviewRect[], defaultGap: number): number {
  const sortedRects = [...rects].sort((a, b) => a.groupIndex - b.groupIndex)
  const strides: number[] = []
  for (let index = 1; index < sortedRects.length; index++) {
    const previous = sortedRects[index - 1]!
    const current = sortedRects[index]!
    const indexDelta = current.groupIndex - previous.groupIndex
    if (indexDelta > 0) {
      strides.push((current.top - previous.top) / indexDelta)
    }
  }
  if (strides.length > 0) {
    strides.sort((a, b) => a - b)
    return strides[Math.floor(strides.length / 2)]!
  }
  const firstRect = sortedRects[0]
  return firstRect ? firstRect.bottom - firstRect.top + defaultGap : 0
}

function getFallbackGap(rects: readonly WorktreeDragPreviewRect[], defaultGap: number): number {
  const sortedRects = [...rects].sort((a, b) => a.groupIndex - b.groupIndex)
  const gaps: number[] = []
  for (let index = 1; index < sortedRects.length; index++) {
    const previous = sortedRects[index - 1]!
    const current = sortedRects[index]!
    if (current.groupIndex === previous.groupIndex + 1) {
      gaps.push(Math.max(0, current.top - previous.bottom))
    }
  }
  if (gaps.length === 0) {
    return defaultGap
  }
  gaps.sort((a, b) => a - b)
  return gaps[Math.floor(gaps.length / 2)]!
}

function resolvePlaceholderId(
  groupIds: readonly string[],
  draggedSet: ReadonlySet<string>,
  draggingWorktreeId?: string | null
): string | null {
  if (draggingWorktreeId && draggedSet.has(draggingWorktreeId)) {
    return draggingWorktreeId
  }
  return groupIds.find((id) => draggedSet.has(id)) ?? null
}

export type WorktreeLayoutMetrics = {
  rects: WorktreeDragPreviewRect[]
  rectById: Map<string, WorktreeDragPreviewRect>
  draggedSet: Set<string>
  placeholderId: string | null
  groupTop: number
  baseTop: number
  fallbackStride: number
  getHeight: (id: string) => number
  getStride: (id: string) => number
}

export function buildWorktreeLayoutMetrics(args: {
  groupIds: readonly string[]
  draggedIds: readonly string[]
  draggingWorktreeId?: string | null
  draggedPreviewHeight?: number | null
  fallbackGap?: number
  scrollTop?: number
  rects: readonly WorktreeDragPreviewRect[]
}): WorktreeLayoutMetrics {
  const rects = args.rects.map((rect) => ({ ...rect, bottom: rect.layoutBottom ?? rect.bottom }))
  const groupIdSet = new Set(args.groupIds)
  const draggedSet = new Set<string>()
  for (const id of args.draggedIds) {
    if (groupIdSet.has(id)) {
      draggedSet.add(id)
    }
  }
  const placeholderId = resolvePlaceholderId(args.groupIds, draggedSet, args.draggingWorktreeId)

  const rectById = new Map<string, WorktreeDragPreviewRect>()
  for (const rect of rects) {
    if (groupIdSet.has(rect.worktreeId)) {
      rectById.set(rect.worktreeId, rect)
    }
  }

  const defaultGap =
    typeof args.fallbackGap === 'number' &&
    Number.isFinite(args.fallbackGap) &&
    args.fallbackGap >= 0
      ? args.fallbackGap
      : 0
  const fallbackStride = getFallbackStride(rects, defaultGap)
  const fallbackGap = getFallbackGap(rects, defaultGap)
  const groupRects = args.groupIds.flatMap((id) => {
    const rect = rectById.get(id)
    return rect ? [rect] : []
  })
  const fallbackHeight = Math.max(0, fallbackStride - fallbackGap)
  const gapAfterById = new Map<string, number>()
  for (let index = 0; index < groupRects.length; index++) {
    const rect = groupRects[index]!
    const nextRect = groupRects[index + 1]
    gapAfterById.set(
      rect.worktreeId,
      nextRect?.groupIndex === rect.groupIndex + 1
        ? Math.max(0, nextRect.top - rect.bottom)
        : fallbackGap
    )
  }

  const draggedPreviewHeight =
    placeholderId === args.draggingWorktreeId &&
    typeof args.draggedPreviewHeight === 'number' &&
    Number.isFinite(args.draggedPreviewHeight) &&
    args.draggedPreviewHeight > 0
      ? args.draggedPreviewHeight
      : null
  const getHeight = (id: string): number => {
    const rect = rectById.get(id)
    if (rect) {
      return rect.bottom - rect.top
    }
    return id === placeholderId && draggedPreviewHeight !== null
      ? draggedPreviewHeight
      : fallbackHeight
  }
  const getStride = (id: string): number => getHeight(id) + (gapAfterById.get(id) ?? fallbackGap)

  const firstGroupRect = groupRects[0]
  let groupTop = firstGroupRect?.top ?? 0
  if (firstGroupRect) {
    // Virtualized leading rows are unmounted; recover the full-list origin from the first rendered row.
    for (let index = 0; index < firstGroupRect.groupIndex; index++) {
      const id = args.groupIds[index]
      if (id) {
        groupTop -= getStride(id)
      }
    }
  }

  // Keep off-screen lifted rows above the scroll viewport from jumping visible rows upward on drag start.
  let anchorShift = 0
  if (
    typeof args.scrollTop === 'number' &&
    Number.isFinite(args.scrollTop) &&
    args.scrollTop > groupTop &&
    draggedSet.size > 1
  ) {
    let cursorTop = groupTop
    let removedAboveViewport = 0
    for (const id of args.groupIds) {
      const measured = rectById.get(id)
      const rowTop = measured?.top ?? cursorTop
      const stride = getStride(id)
      const rowBottom = measured?.bottom ?? rowTop + stride
      if (rowBottom <= args.scrollTop) {
        if (draggedSet.has(id) && id !== placeholderId) {
          removedAboveViewport += stride
        }
      } else {
        break
      }
      cursorTop = rowTop + stride
    }
    anchorShift = Math.min(args.scrollTop - groupTop, removedAboveViewport)
  }

  return {
    rects,
    rectById,
    draggedSet,
    placeholderId,
    groupTop,
    baseTop: groupTop + anchorShift,
    fallbackStride,
    getHeight,
    getStride
  }
}

export type WorktreeDragPreviewLayout = {
  offsets: Map<string, number>
  // Insertion slot in rect coordinates, or null for no-op; the indicator must match the opened gap.
  placeholderTop: number | null
  // How much this group's bottom shifts so subsequent project sections close up with zero blank gap.
  trailingOffset: number
}

export function buildWorktreeDragPreviewOffsets(args: {
  groupIds: readonly string[]
  draggedIds: readonly string[]
  draggingWorktreeId?: string | null
  draggedPreviewHeight?: number | null
  fallbackGap?: number
  scrollTop?: number
  dropIndex: number | null
  collapseSingleWhenNoGap?: boolean
  rects: readonly WorktreeDragPreviewRect[]
}): WorktreeDragPreviewLayout {
  const metrics = buildWorktreeLayoutMetrics(args)
  const { rects, draggedSet, placeholderId, groupTop, baseTop, fallbackStride, getStride } = metrics
  if (draggedSet.size === 0 || !placeholderId) {
    return { offsets: new Map(), placeholderTop: null, trailingOffset: 0 }
  }

  let previewIds: string[]
  let originTop = baseTop
  if (draggedSet.size === 1) {
    if (args.dropIndex === null) {
      if (!args.collapseSingleWhenNoGap) {
        return { offsets: new Map(), placeholderTop: null, trailingOffset: 0 }
      }
      previewIds = args.groupIds.filter((id) => !draggedSet.has(id))
      originTop = groupTop
    } else {
      const nextIds = moveWorktreeIdsWithinGroup(args.groupIds, [placeholderId], args.dropIndex)
      if (arraysEqual(nextIds, args.groupIds)) {
        return { offsets: new Map(), placeholderTop: null, trailingOffset: 0 }
      }
      previewIds = nextIds
      originTop = groupTop
    }
  } else {
    // Lift every moving row out and open a single slot of the grabbed row's height at the drop index.
    const remaining = args.groupIds.filter((id) => !draggedSet.has(id))
    if (args.dropIndex === null) {
      previewIds = remaining
    } else {
      const boundedDropIndex = Math.max(0, Math.min(args.groupIds.length, args.dropIndex))
      let removedBeforeDrop = 0
      for (let i = 0; i < boundedDropIndex; i++) {
        if (draggedSet.has(args.groupIds[i]!)) {
          removedBeforeDrop++
        }
      }
      const insertAt = Math.max(0, Math.min(remaining.length, boundedDropIndex - removedBeforeDrop))
      previewIds = [...remaining.slice(0, insertAt), placeholderId, ...remaining.slice(insertAt)]
    }
  }

  const newIndexById = new Map<string, number>()
  previewIds.forEach((id, index) => newIndexById.set(id, index))

  let originalBottom = groupTop
  for (const id of args.groupIds) {
    originalBottom += getStride(id)
  }

  const targetTopById = new Map<string, number>()
  let nextTop = originTop
  // Lineage units vary in height; replay measured strides instead of reusing old slot tops.
  for (const id of previewIds) {
    targetTopById.set(id, nextTop)
    nextTop += getStride(id)
  }

  const offsets = new Map<string, number>()
  for (const rect of rects) {
    if (draggedSet.has(rect.worktreeId)) {
      continue
    }
    const newIndex = newIndexById.get(rect.worktreeId)
    if (newIndex === undefined) {
      continue
    }
    const fallbackTop = rect.top + (newIndex - rect.groupIndex) * fallbackStride
    const offset = (targetTopById.get(rect.worktreeId) ?? fallbackTop) - rect.top
    if (Math.abs(offset) >= 0.5) {
      offsets.set(rect.worktreeId, offset)
    }
  }
  const rawTrailingOffset = nextTop - originalBottom
  return {
    offsets,
    placeholderTop: args.dropIndex === null ? null : (targetTopById.get(placeholderId) ?? null),
    trailingOffset: Math.abs(rawTrailingOffset) >= 0.5 ? rawTrailingOffset : 0
  }
}
