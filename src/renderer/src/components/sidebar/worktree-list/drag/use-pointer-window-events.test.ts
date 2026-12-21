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

describe('useWorktreePointerDragWindowEvents drop highlight lifetime', () => {
  const originalApi = window.api
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight
  const originalRaf = window.requestAnimationFrame
  const originalCancelRaf = window.cancelAnimationFrame

  afterEach(() => {
    window.api = originalApi
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCancelRaf
  })

  it('keeps highlight alive across listener rebinds, clears on unmount, and ends drag on buttons=0 move', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const sent: (WindowDropHighlightRequest | null)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracker only reads window.api.ownership.updateDropHighlight
    window.api = {
      ownership: { updateDropHighlight: (req: WindowDropHighlightRequest | null) => sent.push(req) }
    } as unknown as typeof window.api
    const frames: FrameRequestCallback[] = []
    window.requestAnimationFrame = (cb) => {
      frames.push(cb)
      return frames.length
    }
    window.cancelAnimationFrame = () => {}
    const flush = () => {
      for (const cb of frames.splice(0)) {
        cb(16)
      }
    }

    const { result, rerender, unmount } = renderHook(
      ({ revision }: { revision: number }) => {
        const runtime = useWorktreeDragRuntime({
          worktreeDragSessionRef: useRef(null),
          statusDropAnchorsRef: useRef(new Map()),
          onWorkspaceBoardDragPreviewCancel: () => {}
        })
        // Fresh ctx on every render simulates a background sidebar row update rebinding listeners.
        const ctx = makeCtx(runtime.clearWorktreeDrag)
        void revision
        useWorktreePointerDragWindowEvents({
          ctx,
          runtime,
          beginWorktreePointerDrag: () => {},
          scheduleWorktreePointerDragFrame: () => {},
          onWorkspaceBoardDragPreviewCommit: () => {},
          onDropWorktreesOnWorkspaceBoard: () => {}
        })
        return runtime
      },
      { initialProps: { revision: 0 } }
    )

    result.current.worktreePointerDragRef.current = makeDrag()
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 1100,
        clientY: 300,
        screenX: 1100,
        screenY: 300
      })
    )
    flush()
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toBeNull()

    // Rebinding listeners during a background sidebar update must not clear the active highlight.
    rerender({ revision: 1 })
    expect(sent).toHaveLength(1)
    expect(result.current.worktreePointerDragRef.current).not.toBeNull()

    // A move with buttons === 0 (missed pointerup) ends the drag and clears the highlight.
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 1120,
        clientY: 300,
        screenX: 1120,
        screenY: 300
      })
    )
    expect(result.current.worktreePointerDragRef.current).toBeNull()
    expect(sent.at(-1)).toBeNull()

    // Actual unmount clears an active highlight.
    result.current.worktreePointerDragRef.current = makeDrag()
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 1100,
        clientY: 300,
        screenX: 1100,
        screenY: 300
      })
    )
    flush()
    expect(sent.at(-1)).not.toBeNull()
    unmount()
    expect(sent.at(-1)).toBeNull()
  })
})
