// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import type { WindowDropHighlightRequest } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import type { WorktreePointerDrag } from './row-state'
import { useWorktreeDragRuntime } from './use-runtime'
import { useWorktreePointerDragWindowEvents } from './use-pointer-window-events'

function makeDrag(): WorktreePointerDrag {
  const copy = { id: 'wt-1', hostId: 'local' as const }
  return {
    pointerId: 1,
    pointerType: 'mouse',
    aliasedPointerId: null,
    ignoredPenPointerIds: new Set(),
    sourceRow: document.createElement('div'),
    startX: 50,
    startY: 50,
    currentX: 50,
    currentY: 50,
    worktreeId: 'wt-1',
    worktreeKey: 'local|wt-1',
    draggedIds: ['wt-1'],
    pickedCopies: [copy],
    draggedCopies: [copy],
    reorderDraggedIds: ['wt-1'],
    reorderDraggedKeys: ['local|wt-1'],
    reorderUnitDraggedKeys: ['local|wt-1'],
    sourceGroupKey: 'backlog',
    rects: [],
    active: true,
    preview: document.createElement('div'),
    previewOffsetX: 0,
    previewOffsetY: 0,
    workspaceBoardDragPreviewRequested: false,
    frameId: null,
    reorderIntent: null,
    latestBoardDropTarget: null,
    latestStatusDropTarget: null
  }
}

function makeCtx(clearWorktreeDrag: () => void): WorktreeDropCommitContext {
  return {
    scrollRef: { current: null },
    workspaceStatuses: [],
    refreshWorktreeDragSession: () => true,
    getWorktreeDragGroups: () => [],
    getWorktreeDragUnitGroups: () => [],
    computeWorktreeDrop: () => null,
    computeWorktreeStatusDrop: () => null,
    getEligibleLineageDropTarget: (target) => target,
    commitWorktreeLineageParentDrop: vi.fn(),
    clearReorderedWorktreeParents: vi.fn(),
    onMoveWorktreesToStatus: vi.fn(),
    onMoveWorktreesToStatusAtIndex: vi.fn(),
    onReorderWorktrees: vi.fn(),
    onPinWorktrees: vi.fn(),
    clearWorktreeDrag
  }
}

const moveOutside = (buttons: number, x = -100): void => {
  window.dispatchEvent(
    new PointerEvent('pointermove', {
      pointerId: 1,
      pointerType: 'mouse',
      buttons,
      clientX: x,
      clientY: 100,
      screenX: x,
      screenY: 100
    })
  )
}

describe('useWorktreePointerDragWindowEvents drop highlight lifetime', () => {
  const originalApi = window.api
  const originalRaf = window.requestAnimationFrame
  const originalCancelRaf = window.cancelAnimationFrame

  afterEach(() => {
    window.api = originalApi
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCancelRaf
  })

  it('keeps highlight alive across listener rebinds, ends drag on buttons=0 move, and clears on unmount', () => {
    const sent: (WindowDropHighlightRequest | null)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracker only reads window.api.ownership.updateDropHighlight
    window.api = {
      ownership: { updateDropHighlight: (req: WindowDropHighlightRequest | null) => sent.push(req) }
    } as unknown as typeof window.api
    const frames: FrameRequestCallback[] = []
    window.requestAnimationFrame = (cb) => frames.push(cb)
    window.cancelAnimationFrame = () => {}
    const flush = () => frames.splice(0).forEach((cb) => cb(16))

    const { result, rerender, unmount } = renderHook(() => {
      const runtime = useWorktreeDragRuntime({
        worktreeDragSessionRef: useRef(null),
        statusDropAnchorsRef: useRef(new Map()),
        onWorkspaceBoardDragPreviewCancel: () => {},
        setWorktreeLift: () => {}
      })
      useWorktreePointerDragWindowEvents({
        ctx: makeCtx(runtime.clearWorktreeDrag),
        runtime,
        beginWorktreePointerDrag: () => {},
        scheduleWorktreePointerDragFrame: () => {},
        onWorkspaceBoardDragPreviewCommit: () => {},
        onDropWorktreesOnWorkspaceBoard: () => {}
      })
      return runtime
    })

    result.current.worktreePointerDragRef.current = makeDrag()
    moveOutside(1)
    flush()
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toBeNull()

    // Rebinding listeners with a fresh ctx mid-drag must not clear the active highlight.
    rerender()
    expect(sent).toHaveLength(1)
    expect(result.current.worktreePointerDragRef.current).not.toBeNull()

    // A move with buttons === 0 (missed pointerup) ends the drag and clears the highlight.
    moveOutside(0, -120)
    expect(result.current.worktreePointerDragRef.current).toBeNull()
    expect(sent.at(-1)).toBeNull()

    // Actual unmount clears an active highlight.
    result.current.worktreePointerDragRef.current = makeDrag()
    moveOutside(1)
    flush()
    expect(sent.at(-1)).not.toBeNull()
    unmount()
    expect(sent.at(-1)).toBeNull()
  })
})
