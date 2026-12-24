// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorktreeDropCommitContext } from '../drag/drop-commit-context'
import type { WorktreePointerDrag } from '../drag/row-state'
import { useWorktreePointerDragWindowEvents } from '../drag/use-pointer-window-events'
import { useWorktreeDragRuntime } from '../drag/use-runtime'
import { useOrderHeldWhileEngaged } from './use-order-hold'

type Listener = (event: Event) => void
const originalApi = window.api
let attached: { type: string; capture: boolean; listener: Listener }[] = []
let list: HTMLElement

/** As a browser runs window listeners: React renders between two of them, and a removed one is skipped. */
function send(event: Event, target: EventTarget = window): void {
  Object.defineProperty(event, 'target', { value: target })
  const heard = attached.filter(
    ({ type, capture }) => type === event.type && (capture || event.bubbles || target === window)
  )
  for (const entry of heard) {
    if (attached.includes(entry)) {
      entry.listener(event)
      flushSync(() => {})
    }
  }
}
const pointer = (type: string, x = 100): PointerEvent =>
  new PointerEvent(type, { bubbles: true, pointerId: 1, buttons: 1, clientX: x, clientY: 100 })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  attached = []
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: unknown, options?: unknown) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks under test add functions only
      attached.push({ type, capture: options !== undefined, listener: listener as Listener })
    }
  )
  vi.spyOn(window, 'removeEventListener').mockImplementation((type: string, listener: unknown) => {
    attached = attached.filter((entry) => entry.type !== type || entry.listener !== listener)
  })
  document.body.innerHTML = '<div data-worktree-sidebar-container><i></i></div>'
  list = document.querySelector('i')!
})
afterEach(() => {
  cleanup()
  window.api = originalApi
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A row of [api, web] in the hand while web has become the more recent one. */
function holdRowWhileWebGetsRecent() {
  const dropTarget = vi.fn(async () => null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only dropTarget and windowKey are read
  window.api = { ownership: { windowKey: 'main', dropTarget } } as unknown as typeof window.api
  const droppedAgainst: string[][] = []
  const hook = renderHook(
    ({ ids }) => {
      const order = useOrderHeldWhileEngaged(ids, 'recent')
      const runtime = useWorktreeDragRuntime({
        worktreeDragSessionRef: useRef(null),
        statusDropAnchorsRef: useRef(new Map()),
        onWorkspaceBoardDragPreviewCancel: () => {},
        setWorktreeLift: () => {}
      })
      const ctx = {
        scrollRef: { current: null },
        workspaceStatuses: [],
        refreshWorktreeDragSession: () => true,
        getEligibleLineageDropTarget: (target: unknown) => target,
        computeWorktreeDrop: () => {
          droppedAgainst.push(order)
          return null
        },
        clearWorktreeDrag: runtime.clearWorktreeDrag
      }
      useWorktreePointerDragWindowEvents({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a drop that finds no place reads no more than this
        ctx: ctx as unknown as WorktreeDropCommitContext,
        runtime,
        beginWorktreePointerDrag: () => {},
        scheduleWorktreePointerDragFrame: () => {},
        onWorkspaceBoardDragPreviewCommit: () => {},
        onDropWorktreesOnWorkspaceBoard: () => {}
      })
      return { order, dragRef: runtime.worktreePointerDragRef }
    },
    { initialProps: { ids: ['api', 'web'] } }
  )
  send(pointer('pointerdown'), list)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields a drop reads
  hook.result.current.dragRef.current = {
    pointerId: 1,
    ignoredPenPointerIds: new Set(),
    active: true,
    start: { y: 0, scrollTop: 0, scrolled: 0 },
    sourceRow: document.createElement('div'),
    pickedCopies: [{ id: 'wt-1', hostId: 'local' }],
    draggedIds: ['wt-1'],
    draggedCopies: [],
    reorderDraggedIds: ['wt-1'],
    reorderDraggedKeys: ['local|wt-1'],
    sourceGroupKey: 'api',
    frameId: null,
    preview: null
  } as unknown as WorktreePointerDrag
  flushSync(() => hook.rerender({ ids: ['web', 'api'] }))
  expect(hook.result.current.order).toEqual(['api', 'web'])
  return { hook, dropTarget, droppedAgainst }
}

it('hands a release to the drag against the order still shown, then lets the new order in', () => {
  const outside = holdRowWhileWebGetsRecent()
  send(pointer('pointerup', -100))
  expect(outside.dropTarget).toHaveBeenCalledTimes(1)
  expect(outside.hook.result.current.dragRef.current).toBeNull()
  vi.runAllTimers()
  flushSync(() => {})
  expect(outside.hook.result.current.order).toEqual(['web', 'api'])
  outside.hook.unmount()

  const inside = holdRowWhileWebGetsRecent()
  send(pointer('pointerup'))
  expect(inside.droppedAgainst).toEqual([['api', 'web']])
  vi.runAllTimers()
  flushSync(() => {})
  expect(inside.hook.result.current.order).toEqual(['web', 'api'])
})

it.each(['pointercancel', 'blur'])('ends the hold after %s', (type) => {
  const { hook } = holdRowWhileWebGetsRecent()
  // A reorder moves the focused row, which blurs it.
  send(new Event('blur'), list)
  vi.runAllTimers()
  flushSync(() => {})
  expect(hook.result.current.order).toEqual(['api', 'web'])

  send(type === 'blur' ? new Event('blur') : pointer(type))
  expect(hook.result.current.dragRef.current).toBeNull()
  vi.runAllTimers()
  flushSync(() => {})
  expect(hook.result.current.order).toEqual(['web', 'api'])
})

it('keeps holding for a press that follows a release at once', () => {
  const { hook } = holdRowWhileWebGetsRecent()
  send(pointer('pointerup'))
  send(pointer('pointerdown'), list)
  vi.runAllTimers()
  flushSync(() => {})
  expect(hook.result.current.order).toEqual(['api', 'web'])
})

it('shows a native drop the order it was aimed at', () => {
  const shown: string[][] = []
  const hook = renderHook(
    ({ ids }) => {
      const order = useOrderHeldWhileEngaged(ids, 'recent')
      useEffect(() => {
        const onDrop = (): void => void shown.push(order)
        window.addEventListener('drop', onDrop)
        return () => window.removeEventListener('drop', onDrop)
      }, [order])
      return order
    },
    { initialProps: { ids: ['api', 'web'] } }
  )
  send(new Event('dragstart', { bubbles: true }), list)
  flushSync(() => hook.rerender({ ids: ['web', 'api'] }))
  send(new Event('drop'))
  expect(shown).toEqual([['api', 'web']])
  vi.runAllTimers()
  flushSync(() => {})
  expect(hook.result.current).toEqual(['web', 'api'])
})
