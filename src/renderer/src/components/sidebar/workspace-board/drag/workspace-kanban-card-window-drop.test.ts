// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceKanbanCardPointerDrag } from './use-workspace-kanban-card-pointer-drag'

const IDENTITY = 'local|wt-1'

function mountBoard() {
  const board = document.createElement('div')
  const lane = document.createElement('div')
  lane.setAttribute('data-workspace-status', 'in-review')
  lane.setAttribute('data-workspace-status-drop-target', 'true')
  lane.getBoundingClientRect = () => new DOMRect(300, 0, 600, 800)
  const card = document.createElement('div')
  card.dataset.workspaceBoardCardId = IDENTITY
  card.dataset.workspaceBoardWorktreeId = 'wt-1'
  lane.append(card)
  const pin = document.createElement('div')
  pin.setAttribute('data-workspace-pin-drop-target', '')
  board.append(lane, pin)
  document.body.append(board)
  document.elementFromPoint = (x) => (x >= 1000 ? null : x >= 920 && x < 960 ? pin : lane)
  return { board, card }
}

describe('dragging a workspace card off the board', () => {
  const originalApi = window.api
  const originalElementFromPoint = document.elementFromPoint
  const dropTarget = vi.fn(async (_x: number, _y: number) => 'main')
  const onDropWorktreesInStatus = vi.fn()
  const onPinWorktrees = vi.fn()
  const frames: FrameRequestCallback[] = []

  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1000)
    vi.stubGlobal('innerHeight', 800)
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an outside drop reads only dropTarget here
    window.api = { ownership: { dropTarget } } as unknown as typeof window.api
  })
  afterEach(() => {
    window.api = originalApi
    document.elementFromPoint = originalElementFromPoint
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  /** Moves along the path and ends the drag at its last point. */
  function dragCard(path: readonly number[], end: 'pointerup' | 'pointercancel' = 'pointerup') {
    const { board, card } = mountBoard()
    const hook = renderHook(() =>
      useWorkspaceKanbanCardPointerDrag({
        open: true,
        boardRef: { current: board },
        selectedWorktreeIds: new Set(),
        selectedWorktrees: [],
        onDropWorktreesInStatus,
        onShouldShowDropIndicator: () => false,
        onPinWorktrees,
        onDragTargetChange: vi.fn(),
        onPinDragTargetChange: vi.fn()
      })
    )
    const at = (x: number) => ({
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: x,
      clientY: 200,
      screenX: x + 40,
      screenY: 260,
      bubbles: true
    })
    card.addEventListener('pointerdown', (event) =>
      hook.result.current.onCardPointerDownCapture(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields
        {
          nativeEvent: event,
          target: card,
          pointerId: 1,
          clientX: event.clientX,
          clientY: event.clientY
        } as never
      )
    )
    act(() => {
      card.dispatchEvent(new PointerEvent('pointerdown', at(400)))
      for (const x of path.slice(0, -1)) {
        document.dispatchEvent(new PointerEvent('pointermove', at(x)))
      }
      frames.splice(0).forEach((run) => run(0))
      document.dispatchEvent(new PointerEvent(end, at(path.at(-1)!)))
    })
    hook.unmount()
  }

  it('hands a release outside to the window move and leaves the lanes alone', () => {
    dragCard([500, 1100])
    expect(dropTarget.mock.calls).toEqual([[1140, 260]])
    expect(onDropWorktreesInStatus).not.toHaveBeenCalled()
  })

  it('still drops on a lane after going out and coming back', () => {
    dragCard([500, 1100, 600])
    expect(dropTarget).not.toHaveBeenCalled()
    expect(onDropWorktreesInStatus.mock.calls).toEqual([
      [{ worktreeKeys: [IDENTITY], status: 'in-review', dropIndex: 1 }]
    ])
  })

  // 940 is over the pin target; 1003 is outside, but near enough to 999 to fall back to its lane.
  it.each([[[500, 600]], [[500, 940]], [[500, 999, 1003]], [[500, 1100]]])(
    'changes nothing when the drag is interrupted at the end of %j',
    (path) => {
      dragCard(path, 'pointercancel')
      expect(dropTarget).not.toHaveBeenCalled()
      expect(onDropWorktreesInStatus).not.toHaveBeenCalled()
      expect(onPinWorktrees).not.toHaveBeenCalled()
    }
  )

  it('pins a card released on the pin target', () => {
    dragCard([500, 940])
    expect(onPinWorktrees.mock.calls).toEqual([[['wt-1']]])
    expect(onDropWorktreesInStatus).not.toHaveBeenCalled()
  })
})
