import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  LOCAL_LAYOUT_STREAM,
  noteLayoutFramePosition
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import {
  isTabPaneTreeHeld,
  onTabPaneTreeRedraw
} from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

const rpcState = vi.hoisted(() => {
  const calls: { target: unknown; method: string; params: unknown }[] = []
  let nextReply: { split: { leafId: string }; frameSeq?: number } = {
    split: { leafId: 'new-leaf' }
  }
  return {
    calls,
    get nextReply() {
      return nextReply
    },
    set nextReply(value: { split: { leafId: string }; frameSeq?: number }) {
      nextReply = value
    }
  }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi
    .fn()
    .mockImplementation(async (target: unknown, method: string, params?: unknown) => {
      rpcState.calls.push({ target, method, params })
      return rpcState.nextReply
    })
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { splitPaneInMain } = await import('./terminal-pane-split-in-main')

const WT = 'repo-1::/work/feature'
const TAB_ID = 'tab-1'
const SOURCE_LEAF = 'leaf-1'

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  rpcState.calls.length = 0
  rpcState.nextReply = { split: { leafId: 'new-leaf' } }
  _resetLayoutFramePositionForTests()
  store.setState(store.getInitialState(), true)
})

function seedTab(tabId: string, leafIds: readonly string[]): void {
  const [first, second] = leafIds
  const root =
    second !== undefined
      ? {
          type: 'split' as const,
          direction: 'vertical' as const,
          ratio: 0.5,
          first: { type: 'leaf' as const, leafId: first! },
          second: { type: 'leaf' as const, leafId: second }
        }
      : { type: 'leaf' as const, leafId: first! }
  store.setState({
    terminalLayoutsByTabId: {
      [tabId]: {
        root,
        activeLeafId: leafIds.at(-1)!,
        expandedLeafId: null
      }
    }
  })
}

describe('splitPaneInMain', () => {
  it('keeps the pane-tree hold until the frame at reply.frameSeq arrives when the reply beats the frame', async () => {
    seedTab(TAB_ID, [SOURCE_LEAF])
    beginLayoutFramePositions(LOCAL_LAYOUT_STREAM)
    noteLayoutFramePosition(4, LOCAL_LAYOUT_STREAM)
    rpcState.nextReply = { split: { leafId: 'new-leaf' }, frameSeq: 5 }

    const redraws: string[] = []
    const stop = onTabPaneTreeRedraw((tabId) => redraws.push(tabId))
    try {
      let drawnLeafId = ''
      const handled = splitPaneInMain(
        {
          worktreeId: WT,
          tabId: TAB_ID,
          sourceLeafId: SOURCE_LEAF,
          direction: 'vertical',
          drawAhead: (leafId) => {
            drawnLeafId = leafId
            seedTab(TAB_ID, [SOURCE_LEAF, leafId])
            return true
          }
        },
        () => {}
      )
      expect(handled).toBe(true)
      expect(drawnLeafId).not.toBe('')

      // Reply arrives with frameSeq: 5 while the stream is still at seq 4.
      await flushMicrotasks()
      expect(rpcState.calls).toHaveLength(1)
      expect(isTabPaneTreeHeld(TAB_ID)).toBe(true)
      expect(redraws).toEqual([])
      expect(
        store.getState().terminalPaneStartsByPaneKey[makePaneKey(TAB_ID, drawnLeafId)]
      ).toEqual({ status: 'starting' })

      // Frame 5 arrives: hold releases and triggers redraw so main's bound pane replaces the hold without flicker.
      noteLayoutFramePosition(5, LOCAL_LAYOUT_STREAM)
      expect(isTabPaneTreeHeld(TAB_ID)).toBe(false)
      expect(redraws).toEqual([TAB_ID])
    } finally {
      stop()
    }
  })

  it('releases the pane-tree hold immediately when the reply has no frameSeq', async () => {
    seedTab(TAB_ID, [SOURCE_LEAF])
    beginLayoutFramePositions(LOCAL_LAYOUT_STREAM)
    noteLayoutFramePosition(4, LOCAL_LAYOUT_STREAM)
    rpcState.nextReply = { split: { leafId: 'new-leaf' } }

    const redraws: string[] = []
    const stop = onTabPaneTreeRedraw((tabId) => redraws.push(tabId))
    try {
      splitPaneInMain(
        {
          worktreeId: WT,
          tabId: TAB_ID,
          sourceLeafId: SOURCE_LEAF,
          direction: 'vertical',
          drawAhead: (leafId) => {
            seedTab(TAB_ID, [SOURCE_LEAF, leafId])
            return true
          }
        },
        () => {}
      )

      await flushMicrotasks()
      expect(isTabPaneTreeHeld(TAB_ID)).toBe(false)
      expect(redraws).toEqual([TAB_ID])
    } finally {
      stop()
    }
  })

  it('falls back to a plain main split when drawAhead returns false', async () => {
    seedTab(TAB_ID, [SOURCE_LEAF])
    splitPaneInMain(
      {
        worktreeId: WT,
        tabId: TAB_ID,
        sourceLeafId: SOURCE_LEAF,
        direction: 'horizontal',
        drawAhead: () => false
      },
      () => {}
    )

    expect(isTabPaneTreeHeld(TAB_ID)).toBe(false)
    expect(store.getState().terminalPaneStartsByPaneKey).toEqual({})

    await flushMicrotasks()
    expect(rpcState.calls).toMatchObject([
      {
        target: { kind: 'local' },
        method: 'terminal.split',
        params: {
          pane: { worktreeId: WT, tabId: TAB_ID, leafId: SOURCE_LEAF },
          direction: 'horizontal'
        }
      }
    ])
  })
})
