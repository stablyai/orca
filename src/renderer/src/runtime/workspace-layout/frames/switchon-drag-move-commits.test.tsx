// @vitest-environment happy-dom
// Verify drag-move commits through a real DndContext + TabDragPointerSensor without act() masking trailing macrotask splits.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { Profiler, useRef } from 'react'
import { DndContext, DragOverlay } from '@dnd-kit/core'
import { SortableContext, useSortable } from '@dnd-kit/sortable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { hasHeldDragEnds } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { installLayoutFrameApplyCheck } from '@/runtime/workspace-layout/testing/workspace-layout-frame-apply-check.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { useTabDragSplit } from '@/components/tab-group/drag/useTabDragSplit'
import { TabGroupBodyDroppable } from '@/components/tab-group/drag/TabGroupBodyDroppable'
import {
  flushMicrotasks,
  GROUP_A,
  GROUP_B,
  seedTwoGroupState,
  tabDragData,
  WT
} from './switchon-one-commit.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const actual = await importOriginal<typeof RuntimeRpcCallModule>()
  return runtimeRpcClientWithLayoutApply({
    ...actual,
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
})

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

vi.mock('@/store/index', async () => {
  const { createTestStore: makeStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: makeStore() }
})

const { useAppStore: store } = await import('@/store/index')

function rectFor(left: number, top: number, width: number, height: number): DOMRect {
  return new DOMRect(left, top, width, height)
}

function SortableTestTab({
  tabId,
  groupId,
  index,
  rect
}: {
  tabId: string
  groupId: string
  index: number
  rect: DOMRect
}): React.JSX.Element {
  const { attributes, listeners, setNodeRef } = useSortable({
    id: `terminal:${tabId}`,
    data: tabDragData(tabId, groupId, index)
  })
  return (
    <button
      ref={(el) => {
        if (el) {
          el.getBoundingClientRect = () => rect
        }
        setNodeRef(el)
      }}
      data-testid={`tab-${tabId}`}
      data-group-id={groupId}
      {...attributes}
      {...listeners}
    >
      {tabId}
    </button>
  )
}

function TestGroupShell({
  groupId,
  bodyRect,
  tabRects
}: {
  groupId: string
  bodyRect: DOMRect
  tabRects: Record<string, DOMRect>
}): React.JSX.Element {
  const tabOrder = store(
    (s) => s.groupsByWorktree[WT]?.find((g) => g.id === groupId)?.tabOrder ?? []
  )
  const bodyNodeRef = useRef<HTMLDivElement | null>(null)
  const setBodyDropRefRef = useRef<((node: HTMLDivElement | null) => void) | null>(null)
  return (
    <div data-tab-group-strip-id={groupId}>
      <SortableContext items={tabOrder.map((id) => `terminal:${id}`)}>
        {tabOrder.map((tabId, index) => (
          <SortableTestTab
            key={tabId}
            tabId={tabId}
            groupId={groupId}
            index={index + 1}
            rect={tabRects[tabId] ?? rectFor(index * 100, 0, 100, 32)}
          />
        ))}
      </SortableContext>
      <TabGroupBodyDroppable
        groupId={groupId}
        worktreeId={WT}
        bodyNodeRef={bodyNodeRef}
        setBodyDropRefRef={setBodyDropRefRef}
      />
      <div
        ref={(el) => {
          if (el) {
            el.getBoundingClientRect = () => bodyRect
          }
          bodyNodeRef.current = el
          setBodyDropRefRef.current?.(el)
        }}
        data-tab-group-body-id={groupId}
        data-worktree-id={WT}
      />
    </div>
  )
}

function yieldMessageChannelTurn(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      channel.port2.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

async function drainSchedulerTasks(): Promise<void> {
  await flushMicrotasks()
  await yieldMessageChannelTurn()
  await flushMicrotasks()
  await yieldMessageChannelTurn()
  await flushMicrotasks()
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'switch-on real DndContext drag move commit count (no act masking)',
  () => {
    let main: TabsDrawnFromMain | undefined
    let oracle: ReturnType<typeof installLayoutFrameApplyCheck> | undefined

    beforeEach(() => {
      _resetLayoutFramePositionForTests()
      vi.stubGlobal(
        'window',
        Object.assign(globalThis.window, {
          api: {
            worktrees: { updateMeta: vi.fn() },
            pty: {
              spawn: vi.fn().mockResolvedValue({ id: 'pty-spawn' }),
              write: vi.fn(),
              resize: vi.fn(),
              kill: vi.fn()
            }
          }
        })
      )
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe(): void {}
          unobserve(): void {}
          disconnect(): void {}
        }
      )
      oracle = installLayoutFrameApplyCheck()
    })

    afterEach(() => {
      cleanup()
      oracle?.uninstall()
      oracle = undefined
      main?.close()
      main = undefined
      layoutApplyTestTransport.reset()
      _resetLayoutFramePositionForTests()
    })

    async function bootAndRender() {
      seedTwoGroupState(store)
      main = await drawTabsFromMain(store)
      oracle?.forgetBuilds()

      let commits = 0
      let shellRenders = 0
      let latestDragActive = false
      const tabRects: Record<string, DOMRect> = {
        t1: rectFor(0, 0, 100, 32),
        t2: rectFor(100, 0, 100, 32),
        t3: rectFor(400, 0, 100, 32)
      }
      const bodyRectA = rectFor(0, 32, 350, 400)
      const bodyRectB = rectFor(400, 32, 350, 400)

      function WorkspaceDragTree(): React.JSX.Element {
        const drag = useTabDragSplit({ worktreeId: WT, enabled: true })
        latestDragActive = drag.activeDrag !== null
        return (
          <div ref={drag.setDragRootNode}>
            <DndContext
              sensors={drag.sensors}
              collisionDetection={drag.collisionDetection}
              onDragStart={drag.onDragStart}
              onDragMove={drag.onDragMove}
              onDragOver={drag.onDragOver}
              onDragEnd={drag.onDragEnd}
              onDragCancel={drag.onDragCancel}
              autoScroll={false}
            >
              <Profiler
                id={`shell-${GROUP_A}`}
                onRender={() => {
                  shellRenders += 1
                }}
              >
                <TestGroupShell groupId={GROUP_A} bodyRect={bodyRectA} tabRects={tabRects} />
              </Profiler>
              <Profiler
                id={`shell-${GROUP_B}`}
                onRender={() => {
                  shellRenders += 1
                }}
              >
                <TestGroupShell groupId={GROUP_B} bodyRect={bodyRectB} tabRects={tabRects} />
              </Profiler>
              {drag.activeDrag ? (
                <DragOverlay dropAnimation={null}>
                  <div data-testid="drag-overlay">dragging</div>
                </DragOverlay>
              ) : null}
            </DndContext>
          </div>
        )
      }

      const rendered = render(
        <Profiler
          id="real-dnd-tree"
          onRender={() => {
            commits += 1
          }}
        >
          <WorkspaceDragTree />
        </Profiler>
      )
      await drainSchedulerTasks()
      return {
        rendered,
        get commits() {
          return commits
        },
        get shellRenders() {
          return shellRenders
        },
        get dragActive() {
          return latestDragActive
        },
        resetCounts() {
          commits = 0
          shellRenders = 0
        }
      }
    }

    async function performDrag(
      el: HTMLElement,
      start: { x: number; y: number },
      end: { x: number; y: number }
    ): Promise<void> {
      fireEvent.pointerDown(el, {
        isPrimary: true,
        button: 0,
        clientX: start.x,
        clientY: start.y
      })
      // Two distance-exceeding samples activate TabDragPointerSensor without waiting 50ms.
      fireEvent.pointerMove(document, { clientX: start.x + 20, clientY: start.y })
      fireEvent.pointerMove(document, { clientX: start.x + 30, clientY: start.y })
      await drainSchedulerTasks()
      fireEvent.pointerMove(document, { clientX: end.x, clientY: end.y })
      await drainSchedulerTasks()
      fireEvent.pointerUp(document, { clientX: end.x, clientY: end.y })
    }

    it('cross-group drag move tears down DragOverlay within the answering flush with 1 store write and <= 4 commits', async () => {
      const ctx = await bootAndRender()
      const tab2 = ctx.rendered.getByTestId('tab-t2')

      // Start dragging t2 over Group B's tab t3 (right side -> index 1 in Group B).
      fireEvent.pointerDown(tab2, { isPrimary: true, button: 0, clientX: 150, clientY: 16 })
      fireEvent.pointerMove(document, { clientX: 170, clientY: 16 })
      fireEvent.pointerMove(document, { clientX: 185, clientY: 16 })
      await drainSchedulerTasks()
      expect(ctx.dragActive).toBe(true)
      expect(ctx.rendered.queryByTestId('drag-overlay')).not.toBeNull()

      fireEvent.pointerMove(document, { clientX: 485, clientY: 16 })
      await drainSchedulerTasks()

      layoutApplyTestTransport.answerWith('pending')
      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })
      ctx.resetCounts()

      // Drop: pointerup must do 0 store writes and 0 commits while held.
      fireEvent.pointerUp(document, { clientX: 485, clientY: 16 })
      await flushMicrotasks()
      expect(storeWrites).toBe(0)
      expect(ctx.commits).toBe(0)
      expect(hasHeldDragEnds()).toBe(true)
      expect(ctx.dragActive).toBe(true)

      // Answer from main WITHOUT act(): answering flush + synchronous completeEnd must commit the move AND tear down DragOverlay before any macrotask.
      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()
      await flushMicrotasks()

      expect(storeWrites).toBe(1)
      expect(hasHeldDragEnds()).toBe(false)
      expect(ctx.dragActive).toBe(false)
      expect(ctx.rendered.queryByTestId('drag-overlay')).toBeNull()
      expect(
        store.getState().groupsByWorktree[WT]?.find((g) => g.id === GROUP_B)?.tabOrder
      ).toEqual(['t3', 't2'])
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_B)
      expect(store.getState().activeTabId).toBe('t2')

      const commitsAfterFlush = ctx.commits
      const shellRendersAfterFlush = ctx.shellRenders
      // Real app runs 3–4 commits inside the single flush task with 1 DOM transition and 0 trailing macrotask commits.
      expect(commitsAfterFlush).toBeGreaterThanOrEqual(1)
      expect(commitsAfterFlush).toBeLessThanOrEqual(4)
      expect(shellRendersAfterFlush).toBe(2)

      // Yield macrotasks so any stray DefaultLane / AnimationManager / SetDroppableDisabled commits would fire.
      await drainSchedulerTasks()
      unsub()

      expect(storeWrites).toBe(1)
      expect(ctx.commits).toBe(commitsAfterFlush)
      expect(ctx.shellRenders).toBe(2)
      expect(oracle?.failures).toEqual([])
    })

    it('same-group reorder commits in 1 store write and <= 4 React commits with zero trailing macrotask commits', async () => {
      const ctx = await bootAndRender()
      const tab2 = ctx.rendered.getByTestId('tab-t2')

      fireEvent.pointerDown(tab2, { isPrimary: true, button: 0, clientX: 150, clientY: 16 })
      fireEvent.pointerMove(document, { clientX: 130, clientY: 16 })
      fireEvent.pointerMove(document, { clientX: 110, clientY: 16 })
      await drainSchedulerTasks()
      fireEvent.pointerMove(document, { clientX: 15, clientY: 16 })
      await drainSchedulerTasks()

      layoutApplyTestTransport.answerWith('pending')
      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })
      ctx.resetCounts()

      fireEvent.pointerUp(document, { clientX: 15, clientY: 16 })
      await flushMicrotasks()
      expect(storeWrites).toBe(0)
      expect(ctx.commits).toBe(0)
      expect(hasHeldDragEnds()).toBe(true)

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()
      await flushMicrotasks()

      const commitsAfterFlush = ctx.commits
      expect(commitsAfterFlush).toBeGreaterThanOrEqual(1)
      expect(commitsAfterFlush).toBeLessThanOrEqual(4)
      expect(ctx.dragActive).toBe(false)
      expect(ctx.rendered.queryByTestId('drag-overlay')).toBeNull()

      await drainSchedulerTasks()
      unsub()

      expect(storeWrites).toBe(1)
      expect(ctx.commits).toBe(commitsAfterFlush)
      expect(ctx.shellRenders).toBe(2)
      expect(
        store.getState().groupsByWorktree[WT]?.find((g) => g.id === GROUP_A)?.tabOrder
      ).toEqual(['t2', 't1'])
      expect(oracle?.failures).toEqual([])
    })

    it('interrupting a held drop with Escape clears drag state synchronously without leaving a hold', async () => {
      const ctx = await bootAndRender()
      const tab2 = ctx.rendered.getByTestId('tab-t2')
      layoutApplyTestTransport.answerWith('pending')
      await performDrag(tab2, { x: 150, y: 16 }, { x: 485, y: 16 })
      await flushMicrotasks()
      expect(hasHeldDragEnds()).toBe(true)
      expect(ctx.dragActive).toBe(true)

      fireEvent.keyDown(window, { code: 'Escape' })
      expect(hasHeldDragEnds()).toBe(false)
      expect(ctx.dragActive).toBe(false)
      expect(ctx.rendered.queryByTestId('drag-overlay')).toBeNull()
    })
  }
)
