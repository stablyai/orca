import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let gridViewOn = true
let boardShownInDom = false
vi.mock('@/lib/workspace/grid-view/grid-view-store', () => ({ canUseGridView: () => gridViewOn }))
vi.mock('../../workspace-board/drag/workspace-kanban-sidebar-drop', () => ({
  clearWorkspaceKanbanSidebarDropTargetVisual: () => {},
  hasWorkspaceKanbanSidebarDropBoard: () => boardShownInDom,
  isWorkspaceKanbanSidebarDropPointInBoard: () => false,
  // A board lane under the pointer ends the frame before the sidebar's own targets.
  updateWorkspaceKanbanSidebarDropTargetVisual: () => ({ status: 'done', isPinDrop: false })
}))
vi.mock('./worktree-sidebar-pointer-drag-dom', () => ({
  updateSidebarDragPreviewPosition: () => {}
}))

import { flushWorktreePointerDragFrame, type WorktreePointerDragFrameArgs } from './pointer-flush'

// The Workspace board's toggle sits at x < 50 in these tests; anywhere else is the grid.
const BOARD_BUTTON = { closest: () => ({}) }
const ELSEWHERE = { closest: () => null }

beforeEach(() => {
  vi.useFakeTimers()
  gridViewOn = true
  boardShownInDom = false
  vi.stubGlobal('document', {
    elementsFromPoint: (x: number) => [x < 50 ? BOARD_BUTTON : ELSEWHERE]
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields the frame flush reads before a board lane ends it.
  return value as T
}

function dragAt(x: number, y: number): WorktreePointerDragFrameArgs['drag'] {
  return stub({
    active: true,
    preview: { dataset: {} },
    currentX: x,
    currentY: y,
    previewOffsetX: 0,
    previewOffsetY: 0,
    workspaceBoardDragPreviewRequested: false,
    workspaceBoardButtonDwellTimer: null,
    frameId: null,
    reorderIntent: null,
    latestBoardDropTarget: null,
    latestStatusDropTarget: null
  })
}

function flush(drag: WorktreePointerDragFrameArgs['drag'], startPreview: () => void): void {
  flushWorktreePointerDragFrame({
    drag,
    ctx: stub({ refreshWorktreeDragSession: () => true }),
    workspaceBoardOpen: false,
    onWorkspaceBoardDragPreviewStart: startPreview,
    onWorkspaceBoardDragPreviewCommit: () => {},
    shouldShowWorkspaceBoardDropIndicator: () => false,
    setWorktreeDragState: () => {},
    setDragOverStatus: () => {},
    setPinDragOver: () => {}
  })
}

it('with the grid view on, a row drag does not open the board as it starts', () => {
  const startPreview = vi.fn()
  const drag = dragAt(400, 300)
  flush(drag, startPreview)
  vi.advanceTimersByTime(1000)
  flush(drag, startPreview)
  expect(startPreview).not.toHaveBeenCalled()
})

it('with the grid view on, resting on the board button opens the board after a short dwell', () => {
  const startPreview = vi.fn()
  const drag = dragAt(20, 900)
  flush(drag, startPreview)
  vi.advanceTimersByTime(200)
  expect(startPreview).not.toHaveBeenCalled()
  vi.advanceTimersByTime(150)
  expect(startPreview).toHaveBeenCalledTimes(1)
})

it('with the grid view on, passing over the board button without resting does not open it', () => {
  const startPreview = vi.fn()
  const drag = dragAt(20, 900)
  flush(drag, startPreview)
  vi.advanceTimersByTime(100)
  drag.currentX = 400
  flush(drag, startPreview)
  vi.advanceTimersByTime(1000)
  expect(startPreview).not.toHaveBeenCalled()
})

it('with the grid view off, the board opens as the drag starts', () => {
  gridViewOn = false
  const startPreview = vi.fn()
  flush(dragAt(400, 300), startPreview)
  expect(startPreview).toHaveBeenCalledTimes(1)
})
