// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WINDOW_DROP_DETACH_MARGIN_PX } from '@/lib/workspace/ownership/window-drop'
import { useWorkspaceBoardPanel } from '../../workspace-board/surface/useWorkspaceBoardPanel'
import { commitWorktreePointerDrop } from './pointer-commit'
import { flushWorktreePointerDragFrame } from './pointer-flush'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import type { WorktreePointerDrag } from './row-state'

function mountBoardDom(): { sheet: HTMLDivElement; cleanup: () => void } {
  const sheet = document.createElement('div')
  sheet.setAttribute('data-workspace-board-sheet', '')
  sheet.getBoundingClientRect = () => new DOMRect(300, 40, 600, 700)

  const surface = document.createElement('div')
  surface.setAttribute('data-workspace-board-selection-surface', '')
  surface.getBoundingClientRect = () => new DOMRect(300, 40, 600, 700)

  const laneRect = new DOMRect(320, 80, 260, 600)
  const lane = document.createElement('div')
  lane.setAttribute('data-workspace-status', 'in-progress')
  lane.setAttribute('data-workspace-status-drop-target', 'true')
  lane.getBoundingClientRect = () => laneRect

  surface.append(lane)
  sheet.append(surface)
  document.body.append(sheet)

  const originalElementFromPoint = document.elementFromPoint
  document.elementFromPoint = (x: number, y: number): Element | null =>
    x >= laneRect.left && x <= laneRect.right && y >= laneRect.top && y <= laneRect.bottom
      ? lane
      : null

  return {
    sheet,
    cleanup: () => {
      document.elementFromPoint = originalElementFromPoint
      sheet.remove()
    }
  }
}

function makeDrag(): WorktreePointerDrag {
  const sourceRow = document.createElement('div')
  const preview = document.createElement('div')
  const copy = { id: 'wt-1', hostId: 'local' as const }
  return {
    pointerId: 1,
    pointerType: 'mouse',
    aliasedPointerId: null,
    ignoredPenPointerIds: new Set(),
    sourceRow,
    startX: 120,
    startY: 120,
    start: { y: 120, scrollTop: 0, scrolled: 0 },
    currentX: 400,
    currentY: 200,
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
    preview,
    previewOffsetX: 0,
    previewOffsetY: 0,
    workspaceBoardDragPreviewRequested: false,
    frameId: null,
    reorderIntent: null,
    latestBoardDropTarget: null,
    latestStatusDropTarget: null
  }
}

function makePointerEvent(clientX: number, clientY: number): PointerEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: commitWorktreePointerDrop and dropOutsideWindow read only pointerType and coordinates
  return {
    pointerType: 'mouse',
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY
  } as unknown as PointerEvent
}

describe('workspace board restoration after outside window drop', () => {
  const originalApi = window.api
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight
  let cleanupBoard: (() => void) | null = null

  afterEach(() => {
    cleanupBoard?.()
    cleanupBoard = null
    window.api = originalApi
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
  })

  function setupHarness(args: {
    initialBoardOpen: boolean
    dropTarget: (x: number, y: number) => Promise<string | null>
  }) {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropOutsideWindow reads only window.api.ownership.dropTarget
    window.api = { ownership: { dropTarget: args.dropTarget } } as unknown as typeof window.api

    const boardPanel = renderHook(() => useWorkspaceBoardPanel())
    if (args.initialBoardOpen) {
      act(() => boardPanel.result.current.openWorkspaceBoard())
    }

    const onMoveWorktreesToStatus = vi.fn()
    const onMoveWorktreesToStatusAtIndex = vi.fn()
    const onReorderWorktrees = vi.fn()
    const onPinWorktrees = vi.fn()
    const onDropWorktreesOnWorkspaceBoard = vi.fn()

    const ctx: WorktreeDropCommitContext = {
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
      onMoveWorktreesToStatus,
      onMoveWorktreesToStatusAtIndex,
      onReorderWorktrees,
      onPinWorktrees,
      clearWorktreeDrag: () => boardPanel.result.current.cancelWorkspaceBoardDragPreview()
    }

    return {
      boardPanel,
      ctx,
      writes: {
        onMoveWorktreesToStatus,
        onMoveWorktreesToStatusAtIndex,
        onReorderWorktrees,
        onPinWorktrees,
        onDropWorktreesOnWorkspaceBoard
      }
    }
  }

  it('closes a drag-previewed board and skips local writes after crossing it and releasing outside (detach or near-miss)', () => {
    for (const releaseX of [1000 + WINDOW_DROP_DETACH_MARGIN_PX + 20, 1000 + 8]) {
      const dropTarget = vi.fn(async () => null)
      const { boardPanel, ctx, writes } = setupHarness({ initialBoardOpen: false, dropTarget })
      const drag = makeDrag()

      // First frame opens the drag preview while pointer is in the sidebar.
      drag.currentX = 120
      drag.currentY = 200
      act(() =>
        flushWorktreePointerDragFrame({
          drag,
          ctx,
          workspaceBoardOpen: boardPanel.result.current.workspaceBoardOpen,
          onWorkspaceBoardDragPreviewStart: boardPanel.result.current.previewWorkspaceBoardFromDrag,
          shouldShowWorkspaceBoardDropIndicator: () => true,
          setWorktreeDragState: () => {},
          setWorktreeLift: () => {},
          setDragOverStatus: () => {},
          setPinDragOver: () => {}
        })
      )
      expect(boardPanel.result.current.workspaceBoardDragPreviewOpen).toBe(true)
      expect(boardPanel.result.current.workspaceBoardOpen).toBe(false)

      // Mount the previewed board and drag across it before leaving the window.
      cleanupBoard = mountBoardDom().cleanup
      drag.currentX = 400
      drag.currentY = 200
      act(() =>
        flushWorktreePointerDragFrame({
          drag,
          ctx,
          workspaceBoardOpen: boardPanel.result.current.workspaceBoardOpen,
          onWorkspaceBoardDragPreviewStart: boardPanel.result.current.previewWorkspaceBoardFromDrag,
          shouldShowWorkspaceBoardDropIndicator: () => true,
          setWorktreeDragState: () => {},
          setWorktreeLift: () => {},
          setDragOverStatus: () => {},
          setPinDragOver: () => {}
        })
      )
      expect(boardPanel.result.current.workspaceBoardOpen).toBe(false)
      expect(boardPanel.result.current.workspaceBoardDragPreviewOpen).toBe(true)

      act(() =>
        commitWorktreePointerDrop({
          event: makePointerEvent(releaseX, 200),
          drag,
          ctx,
          onWorkspaceBoardDragPreviewCommit:
            boardPanel.result.current.solidifyWorkspaceBoardFromDrag,
          onDropWorktreesOnWorkspaceBoard: writes.onDropWorktreesOnWorkspaceBoard
        })
      )

      expect(boardPanel.result.current.workspaceBoardOpen).toBe(false)
      expect(boardPanel.result.current.workspaceBoardDragPreviewOpen).toBe(false)
      expect(boardPanel.result.current.workspaceBoardRenderedOpen).toBe(false)
      expect(writes.onDropWorktreesOnWorkspaceBoard).not.toHaveBeenCalled()
      expect(writes.onMoveWorktreesToStatus).not.toHaveBeenCalled()
      expect(writes.onMoveWorktreesToStatusAtIndex).not.toHaveBeenCalled()
      expect(writes.onReorderWorktrees).not.toHaveBeenCalled()
      expect(writes.onPinWorktrees).not.toHaveBeenCalled()

      cleanupBoard()
      cleanupBoard = null
      boardPanel.unmount()
    }
  })

  it('keeps an already-open board open after crossing it and releasing outside', () => {
    const dropTarget = vi.fn(async () => null)
    const { boardPanel, ctx, writes } = setupHarness({ initialBoardOpen: true, dropTarget })
    cleanupBoard = mountBoardDom().cleanup
    const drag = makeDrag()

    act(() =>
      flushWorktreePointerDragFrame({
        drag,
        ctx,
        workspaceBoardOpen: boardPanel.result.current.workspaceBoardOpen,
        onWorkspaceBoardDragPreviewStart: boardPanel.result.current.previewWorkspaceBoardFromDrag,
        shouldShowWorkspaceBoardDropIndicator: () => true,
        setWorktreeDragState: () => {},
        setWorktreeLift: () => {},
        setDragOverStatus: () => {},
        setPinDragOver: () => {}
      })
    )
    act(() =>
      commitWorktreePointerDrop({
        event: makePointerEvent(1000 + WINDOW_DROP_DETACH_MARGIN_PX + 20, 200),
        drag,
        ctx,
        onWorkspaceBoardDragPreviewCommit: boardPanel.result.current.solidifyWorkspaceBoardFromDrag,
        onDropWorktreesOnWorkspaceBoard: writes.onDropWorktreesOnWorkspaceBoard
      })
    )

    expect(boardPanel.result.current.workspaceBoardOpen).toBe(true)
    expect(boardPanel.result.current.workspaceBoardRenderedOpen).toBe(true)
    expect(writes.onDropWorktreesOnWorkspaceBoard).not.toHaveBeenCalled()
    expect(writes.onReorderWorktrees).not.toHaveBeenCalled()
    boardPanel.unmount()
  })

  it('solidifies a drag-previewed board when released inside the board', () => {
    const dropTarget = vi.fn(async () => null)
    const { boardPanel, ctx, writes } = setupHarness({ initialBoardOpen: false, dropTarget })
    const drag = makeDrag()

    drag.currentX = 120
    drag.currentY = 200
    act(() =>
      flushWorktreePointerDragFrame({
        drag,
        ctx,
        workspaceBoardOpen: boardPanel.result.current.workspaceBoardOpen,
        onWorkspaceBoardDragPreviewStart: boardPanel.result.current.previewWorkspaceBoardFromDrag,
        shouldShowWorkspaceBoardDropIndicator: () => true,
        setWorktreeDragState: () => {},
        setWorktreeLift: () => {},
        setDragOverStatus: () => {},
        setPinDragOver: () => {}
      })
    )

    cleanupBoard = mountBoardDom().cleanup
    drag.currentX = 400
    drag.currentY = 200
    act(() =>
      flushWorktreePointerDragFrame({
        drag,
        ctx,
        workspaceBoardOpen: boardPanel.result.current.workspaceBoardOpen,
        onWorkspaceBoardDragPreviewStart: boardPanel.result.current.previewWorkspaceBoardFromDrag,
        shouldShowWorkspaceBoardDropIndicator: () => true,
        setWorktreeDragState: () => {},
        setWorktreeLift: () => {},
        setDragOverStatus: () => {},
        setPinDragOver: () => {}
      })
    )
    act(() =>
      commitWorktreePointerDrop({
        event: makePointerEvent(400, 200),
        drag,
        ctx,
        onWorkspaceBoardDragPreviewCommit: boardPanel.result.current.solidifyWorkspaceBoardFromDrag,
        onDropWorktreesOnWorkspaceBoard: writes.onDropWorktreesOnWorkspaceBoard
      })
    )

    expect(boardPanel.result.current.workspaceBoardOpen).toBe(true)
    expect(boardPanel.result.current.workspaceBoardDragPreviewOpen).toBe(false)
    expect(writes.onDropWorktreesOnWorkspaceBoard).toHaveBeenCalledTimes(1)
    boardPanel.unmount()
  })

  it('lets a card that changed group mid-drag leave the window, but ends the drag of one that is gone', () => {
    for (const { listed, asked } of [
      { listed: ['local|wt-1'], asked: [[1056, 200]] },
      { listed: [], asked: [] }
    ]) {
      const dropTarget = vi.fn(async (_x: number, _y: number) => 'main')
      const { boardPanel, ctx, writes } = setupHarness({ initialBoardOpen: false, dropTarget })
      let current: WorktreePointerDrag | null = makeDrag()
      ctx.refreshWorktreeDragSession = () => false
      ctx.getWorktreeDragGroups = () => [{ key: 'in-review', worktreeIds: listed }]
      ctx.clearWorktreeDrag = () => {
        current = null
      }
      act(() =>
        flushWorktreePointerDragFrame({
          drag: current!,
          ctx,
          workspaceBoardOpen: false,
          onWorkspaceBoardDragPreviewStart: () => {},
          shouldShowWorkspaceBoardDropIndicator: () => true,
          setWorktreeDragState: () => {},
          setWorktreeLift: () => {},
          setDragOverStatus: () => {},
          setPinDragOver: () => {}
        })
      )
      if (current) {
        commitWorktreePointerDrop({
          event: makePointerEvent(1056, 200),
          drag: current,
          ctx,
          onWorkspaceBoardDragPreviewCommit: () => {},
          onDropWorktreesOnWorkspaceBoard: writes.onDropWorktreesOnWorkspaceBoard
        })
      }
      expect(dropTarget.mock.calls).toEqual(asked)
      expect(writes.onDropWorktreesOnWorkspaceBoard).not.toHaveBeenCalled()
      boardPanel.unmount()
    }
  })
})
