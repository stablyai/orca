// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRef, useState } from 'react'
import type { WindowDropHighlightRequest } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import type { WorktreeLift } from './lifted-workspace-rows'
import type { WorktreePointerDrag } from './row-state'
import { useWorktreeDragRuntime } from './use-runtime'
import { commitWorktreePointerDrop } from './pointer-commit'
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
    start: { y: 50, scrollTop: 0, scrolled: 0 },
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

  it('keeps highlight alive across listener rebinds, ends the drag when its release is lost, and clears on unmount', () => {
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

    // Without a release after it, a move with no button ends the drag and clears the highlight.
    vi.useFakeTimers()
    moveOutside(0, -120)
    vi.runAllTimers()
    vi.useRealTimers()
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
  it('has the cards back in the list when a release from outside is measured', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the presence of dropTarget is read
    window.api = { ownership: { dropTarget: vi.fn() } } as unknown as typeof window.api
    const drag: WorktreePointerDrag = {
      ...makeDrag(),
      pickedCopies: ['wt-1', 'wt-2'].map((id) => ({ id, hostId: 'local' as const })),
      reorderDraggedKeys: ['local|wt-1', 'local|wt-2']
    }
    const measured: (WorktreeLift | null)[] = []
    const { result, unmount } = renderHook(() => {
      const [lift, setWorktreeLift] = useState<WorktreeLift | null>(null)
      const runtime = useWorktreeDragRuntime({
        worktreeDragSessionRef: useRef(null),
        statusDropAnchorsRef: useRef(new Map()),
        onWorkspaceBoardDragPreviewCancel: () => {},
        setWorktreeLift
      })
      const shown = useRef(lift)
      shown.current = lift
      useWorktreePointerDragWindowEvents({
        ctx: {
          ...makeCtx(runtime.clearWorktreeDrag),
          computeWorktreeDrop: () => {
            measured.push(shown.current)
            return null
          }
        },
        runtime,
        beginWorktreePointerDrag: () => {},
        scheduleWorktreePointerDragFrame: () => {},
        onWorkspaceBoardDragPreviewCommit: () => {},
        onDropWorktreesOnWorkspaceBoard: () => {}
      })
      return { runtime, shown }
    })
    result.current.runtime.worktreePointerDragRef.current = drag
    moveOutside(1)
    expect(result.current.shown.current).toEqual({
      identities: ['local|wt-1', 'local|wt-2'],
      slot: null
    })
    window.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 1, clientX: 100, clientY: 100 })
    )
    expect(measured).toEqual([{ identities: ['local|wt-1'], slot: 'local|wt-1' }])
    unmount()
  })

  it('keeps the cards out of the list until the drop on another window is answered, or a new drag starts', async () => {
    const answers: ((target: string) => void)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only dropTarget and windowKey are read
    window.api = {
      ownership: {
        windowKey: 'main',
        dropTarget: () => new Promise<string>((resolve) => answers.push(resolve))
      }
    } as unknown as typeof window.api
    const { result, unmount } = renderHook(() => {
      const [lift, setWorktreeLift] = useState<WorktreeLift | null>(null)
      const runtime = useWorktreeDragRuntime({
        worktreeDragSessionRef: useRef(null),
        statusDropAnchorsRef: useRef(new Map()),
        onWorkspaceBoardDragPreviewCancel: () => {},
        setWorktreeLift
      })
      useWorktreePointerDragWindowEvents({
        ctx: makeCtx(runtime.clearWorktreeDrag),
        runtime,
        beginWorktreePointerDrag: () => {},
        scheduleWorktreePointerDragFrame: () => {},
        onWorkspaceBoardDragPreviewCommit: () => {},
        onDropWorktreesOnWorkspaceBoard: () => {}
      })
      return { runtime, lift }
    })
    const drag: WorktreePointerDrag = {
      ...makeDrag(),
      pickedCopies: ['wt-1', 'wt-2'].map((id) => ({ id, hostId: 'local' as const })),
      reorderDraggedKeys: ['local|wt-1', 'local|wt-2']
    }
    const dropOutside = (): void =>
      act(() => {
        result.current.runtime.worktreePointerDragRef.current = { ...drag }
        moveOutside(1)
        window.dispatchEvent(
          new PointerEvent('pointerup', { pointerId: 1, clientX: -100, clientY: 100 })
        )
      })

    dropOutside()
    expect(result.current.lift?.identities).toEqual(['local|wt-1', 'local|wt-2'])
    // This window itself is the target, so nothing moves and the cards come back.
    await act(async () => answers.shift()?.('main'))
    expect(result.current.lift).toBeNull()

    dropOutside()
    expect(result.current.lift).not.toBeNull()
    act(() => {
      result.current.runtime.worktreePointerDragRef.current = { ...makeDrag(), active: false }
      moveOutside(1, 100)
    })
    expect(result.current.lift).toBeNull()
    unmount()
  })

  describe('board preview while the drag is outside', () => {
    const hidden = (): boolean =>
      document.documentElement.hasAttribute('data-worktree-drag-left-window')
    const end = (type: string, x: number) => (): boolean =>
      window.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: 100 }))
    const answers = (target: string | null) => async (): Promise<string | null> => target

    function startDrag(dropTarget: () => Promise<string | null>) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only dropTarget and windowKey are read
      window.api = { ownership: { windowKey: 'main', dropTarget } } as unknown as typeof window.api
      const { result, unmount } = renderHook(() => {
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
      return unmount
    }

    it('hides 12 px outside, returns only inside, and leaves a board the user opened alone', () => {
      const unmount = startDrag(answers(null))
      const seen = [20, -11, -12, -1, 0, -11, -12].map((x) => {
        moveOutside(1, x)
        return hidden()
      })
      expect(seen).toEqual([false, false, true, true, false, false, true])

      const css = readFileSync(join(process.cwd(), 'src/renderer/src/assets/main.css'), 'utf8')
      const rule = css.match(/(\[data-worktree-drag-left-window\][^{]+)\{\s*opacity: 0;/)![1]!
      const hides = (attributes: string): boolean => {
        document.body.innerHTML = `<div class="workspace-kanban-sheet-content" ${attributes}></div>`
        return document.body.firstElementChild!.matches(rule.trim())
      }
      expect(hides('data-workspace-board-drag-preview="true"')).toBe(true)
      expect(hides('')).toBe(false)
      unmount()
    })

    it.each<[string, () => unknown, (() => Promise<string | null>)?]>([
      ['a drop outside', end('pointerup', -100)],
      ['a drop on another window', end('pointerup', -100), answers('window-2')],
      ['a refused drop', end('pointerup', -100), () => Promise.reject(new Error('refused'))],
      ['a release near the edge', end('pointerup', -10)],
      ['a cancelled pointer', end('pointercancel', -100)],
      ['a missed release', () => moveOutside(0)],
      [
        'Escape',
        () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      ],
      ['the window losing focus', () => window.dispatchEvent(new Event('blur'))]
    ])('shows for the next drag after %s', async (_name, finish, dropTarget = answers(null)) => {
      const unmount = startDrag(dropTarget)
      moveOutside(1)
      expect(hidden()).toBe(true)
      vi.useFakeTimers()
      await act(async () => {
        finish()
        await vi.runAllTimersAsync()
      })
      vi.useRealTimers()
      expect(hidden()).toBe(false)
      unmount()
    })
  })
})

it.each([
  { release: 'where the drag began', y: 50, scrollTop: 0, moved: false },
  { release: 'there after the list scrolled', y: 20, scrollTop: 30, moved: false },
  {
    release: 'at the same place on screen after a small scroll',
    y: 50,
    scrollTop: 13,
    moved: false
  },
  { release: 'at the same place on screen after a long scroll', y: 50, scrollTop: 90, moved: true },
  { release: 'on the next row', y: 65, scrollTop: 0, moved: true }
])('moves the cards only away from the start: $release', ({ y, scrollTop, moved }) => {
  const list = document.createElement('div')
  list.scrollTop = scrollTop
  const ctx: WorktreeDropCommitContext = {
    ...makeCtx(() => {}),
    scrollRef: { current: list },
    computeWorktreeDrop: () => ({
      dropIndex: 1,
      dropIndicatorY: 0,
      previewOffsetsByWorktreeId: new Map(),
      dropAnchorId: null
    })
  }
  commitWorktreePointerDrop({
    event: new PointerEvent('pointerup', { clientX: 50, clientY: y }),
    drag: makeDrag(),
    ctx,
    onWorkspaceBoardDragPreviewCommit: () => {},
    onDropWorktreesOnWorkspaceBoard: () => {}
  })
  expect(vi.mocked(ctx.onReorderWorktrees).mock.calls.length > 0).toBe(moved)
})
