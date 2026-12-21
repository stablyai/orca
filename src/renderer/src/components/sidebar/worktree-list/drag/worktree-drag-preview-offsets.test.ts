import { describe, expect, it } from 'vitest'
import { buildWorktreeClosedUpHitRects } from './worktree-closed-up-offsets'
import {
  buildWorktreeDragPreviewOffsets,
  type WorktreeDragPreviewRect
} from './worktree-drag-preview-offsets'
import { computeWorktreeSidebarDropPreview } from './worktree-sidebar-drop-preview'
import { moveWorktreeIdsWithinGroup } from './worktree-manual-order'

const HEIGHT = 40
const GAP = 4
const STRIDE = HEIGHT + GAP

function makeRects(
  ids: readonly string[],
  startIndex = 0,
  endIndex = ids.length
): WorktreeDragPreviewRect[] {
  const rects: WorktreeDragPreviewRect[] = []
  for (let i = startIndex; i < endIndex; i += 1) {
    const top = i * STRIDE
    rects.push({
      worktreeId: ids[i]!,
      groupIndex: i,
      top,
      bottom: top + HEIGHT,
      layoutBottom: top + STRIDE
    })
  }
  return rects
}

describe('multi-row workspace drag lift & closed-up preview', () => {
  it('closes up 3 neighboring lifted rows and opens one gap at the drop slot', () => {
    const groupIds = ['a', 'b', 'c', 'd', 'e']
    const rects = makeRects(groupIds)

    // At initial slot (dropIndex = 0): [GAP(a), d, e] -> d and e both slide up by 2 strides.
    const atStart = buildWorktreeDragPreviewOffsets({
      groupIds,
      draggedIds: ['a', 'b', 'c'],
      draggingWorktreeId: 'a',
      fallbackGap: GAP,
      dropIndex: 0,
      rects
    })
    expect(atStart.placeholderTop).toBe(0)
    expect(atStart.trailingOffset).toBe(-2 * STRIDE)
    expect(atStart.offsets.get('d')).toBe(-2 * STRIDE)
    expect(atStart.offsets.get('e')).toBe(-2 * STRIDE)
    expect(atStart.offsets.has('a')).toBe(false)
    expect(atStart.offsets.has('b')).toBe(false)
    expect(atStart.offsets.has('c')).toBe(false)

    // After d (dropIndex = 4): [d, GAP(a), e] -> d at 0 (-3*STRIDE), GAP at STRIDE, e at 2*STRIDE (-2*STRIDE).
    const afterD = buildWorktreeDragPreviewOffsets({
      groupIds,
      draggedIds: ['a', 'b', 'c'],
      draggingWorktreeId: 'a',
      fallbackGap: GAP,
      dropIndex: 4,
      rects
    })
    expect(afterD.placeholderTop).toBe(STRIDE)
    expect(afterD.offsets.get('d')).toBe(-3 * STRIDE)
    expect(afterD.offsets.get('e')).toBe(-2 * STRIDE)
  })

  it('closes up 3 non-neighboring rows and aligns hit-testing with their closed-up visual positions', () => {
    const groupIds = ['a', 'b', 'c', 'd', 'e', 'f']
    const draggedIds = ['a', 'c', 'e']
    const rects = makeRects(groupIds)

    // Closed-up reference layout (grabbed c): [b@0, c@44, d@88, f@132].
    const closed = buildWorktreeClosedUpHitRects({
      groupIds,
      draggedIds,
      draggingWorktreeId: 'c',
      fallbackGap: GAP,
      rects
    })
    expect(closed?.rects.map((r) => [r.worktreeId, r.top])).toEqual([
      ['b', 0],
      ['c', STRIDE],
      ['d', 2 * STRIDE],
      ['f', 3 * STRIDE]
    ])

    // Pointer over closed-up d (center at 2*STRIDE + 20) lands after d: [b, d, a, c, e, f].
    const preview = computeWorktreeSidebarDropPreview({
      pointerY: 2 * STRIDE + HEIGHT / 2,
      containerTop: 0,
      scrollTop: 0,
      rects,
      groupIds,
      draggedIds,
      draggingWorktreeId: 'c',
      fallbackGap: GAP
    })
    expect(preview).not.toBeNull()
    expect(moveWorktreeIdsWithinGroup(groupIds, draggedIds, preview!.dropIndex)).toEqual([
      'b',
      'd',
      'a',
      'c',
      'e',
      'f'
    ])
    // Visual positions: b@0 (-STRIDE), d@STRIDE (-2*STRIDE), GAP@2*STRIDE, f@3*STRIDE (-2*STRIDE).
    expect(preview!.previewOffsetsByWorktreeId.get('b')).toBe(-STRIDE)
    expect(preview!.previewOffsetsByWorktreeId.get('d')).toBe(-2 * STRIDE)
    expect(preview!.previewOffsetsByWorktreeId.get('f')).toBe(-2 * STRIDE)
    expect(preview!.dropIndicatorY).toBe(2 * STRIDE - 3)
  })

  it('allows boundary drops at top and bottom when the grabbed row is not index 0 or last', () => {
    const groupIds = ['a', 'b', 'c', 'd', 'e']
    const rects = makeRects(groupIds)

    // Grabbed c of [a, b, c]: dragging slightly above top of closed-up list lands at top.
    const atTop = computeWorktreeSidebarDropPreview({
      pointerY: -12,
      containerTop: 0,
      scrollTop: 0,
      rects,
      groupIds,
      draggedIds: ['a', 'b', 'c'],
      draggingWorktreeId: 'c',
      fallbackGap: GAP
    })
    expect(atTop?.dropIndex).toBe(0)
    expect(moveWorktreeIdsWithinGroup(groupIds, ['a', 'b', 'c'], atTop!.dropIndex)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e'
    ])

    // Grabbed c of [c, d, e]: dragging slightly below bottom of closed-up list lands at end.
    const atBottom = computeWorktreeSidebarDropPreview({
      pointerY: 3 * STRIDE + 12,
      containerTop: 0,
      scrollTop: 0,
      rects,
      groupIds,
      draggedIds: ['c', 'd', 'e'],
      draggingWorktreeId: 'c',
      fallbackGap: GAP
    })
    expect(atBottom?.dropIndex).toBe(groupIds.length)
    expect(moveWorktreeIdsWithinGroup(groupIds, ['c', 'd', 'e'], atBottom!.dropIndex)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e'
    ])
  })

  it('does not jump visible rows in a 200-row virtualized list when selected rows are scrolled above viewport', () => {
    const groupIds = Array.from({ length: 200 }, (_, i) => `w${i}`)
    const draggedIds = ['w0', 'w1', 'w2', 'w3', 'w4', 'w100']
    const scrollTop = 100 * STRIDE
    // Mounted overscan window around w100 plus retained rects for off-screen dragged rows.
    const rects = [...makeRects(groupIds, 0, 5), ...makeRects(groupIds, 90, 120)]

    const layout = buildWorktreeDragPreviewOffsets({
      groupIds,
      draggedIds,
      draggingWorktreeId: 'w100',
      fallbackGap: GAP,
      scrollTop,
      dropIndex: 100,
      rects
    })
    // w99 and w101 stay right where they are (0 offset); GAP stays right at w100's slot.
    expect(layout.offsets.get('w99')).toBeUndefined()
    expect(layout.offsets.get('w101')).toBeUndefined()
    expect(layout.placeholderTop).toBe(100 * STRIDE)
    expect(layout.trailingOffset).toBe(0)

    // When scrolled back to top (scrollTop = 0), w5 closes all the way up to 0.
    const atTop = buildWorktreeDragPreviewOffsets({
      groupIds,
      draggedIds,
      draggingWorktreeId: 'w100',
      fallbackGap: GAP,
      scrollTop: 0,
      dropIndex: 0,
      rects: makeRects(groupIds, 0, 20)
    })
    expect(atTop.placeholderTop).toBe(0)
    // w5 was at 5*STRIDE, now sits right after the single gap at 1*STRIDE -> -4*STRIDE.
    expect(atTop.offsets.get('w5')).toBe(-4 * STRIDE)
  })

  it('closes up with zero gap when dropIndex is null and ignores rows from other groups', () => {
    const groupIds = ['a1', 'a2', 'a3', 'a4']
    const rects = makeRects(groupIds)

    // Cross-project selection: b1 is not in groupIds so only a1 and a3 lift here.
    const closed = buildWorktreeDragPreviewOffsets({
      groupIds,
      draggedIds: ['a1', 'a3', 'b1'],
      draggingWorktreeId: 'a1',
      fallbackGap: GAP,
      dropIndex: null,
      rects
    })
    expect(closed.placeholderTop).toBeNull()
    expect(closed.offsets.get('a2')).toBe(-STRIDE)
    expect(closed.offsets.get('a4')).toBe(-2 * STRIDE)
  })
})
