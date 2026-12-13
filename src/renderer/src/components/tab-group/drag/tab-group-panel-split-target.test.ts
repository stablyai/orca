import { describe, expect, it, vi } from 'vitest'
import type { DragEndEvent } from '@dnd-kit/core'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  resolveActivePaneColumnSplitTarget,
  type TabGroupPanelGeometryEntry
} from './tab-group-panel-split-target'

vi.mock('@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs', () => ({
  isDesktopCreatedTabInFrameDrawnServerWorkspace: () => false,
  serverTabCount: (_workspace: string, tabOrder: readonly string[]) => tabOrder.length
}))

describe('resolveActivePaneColumnSplitTarget', () => {
  const tab = {
    kind: 'tab',
    worktreeId: 'wt',
    groupId: 'g1',
    unifiedTabId: 't1',
    visibleTabId: 't1',
    tabType: 'terminal',
    label: 'one'
  } as const
  const groupsByWorktree: Record<string, TabGroup[]> = {
    wt: [
      { id: 'g1', worktreeId: 'wt', activeTabId: 't1', tabOrder: ['t1', 't2'] },
      { id: 'g2', worktreeId: 'wt', activeTabId: 't3', tabOrder: ['t3'] }
    ]
  }
  const layoutByWorktree = {
    wt: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'g1' },
      second: { type: 'leaf', groupId: 'g2' }
    }
  } as const
  const dragEnd: DragEndEvent = {
    activatorEvent: new Event('pointerdown'),
    active: {
      id: 't1',
      data: { current: tab },
      rect: { current: { initial: null, translated: null } }
    },
    collisions: null,
    delta: { x: 0, y: 0 },
    over: null
  }

  function resolve(entries: TabGroupPanelGeometryEntry[], pointer: { x: number; y: number }) {
    return resolveActivePaneColumnSplitTarget({
      event: dragEnd,
      groupsByWorktree,
      layoutByWorktree,
      worktreeId: 'wt',
      getDragPointer: () => pointer,
      geometry: { entries, byGroupId: new Map(entries.map((entry) => [entry.groupId, entry])) }
    })?.zone
  }

  function rect(left: number, top: number, width: number, height: number): DOMRect {
    const right = left + width
    const bottom = top + height
    return { x: left, y: top, left, top, width, height, right, bottom, toJSON: () => ({}) }
  }

  // A 36px strip sits above each measured body.
  const panels: TabGroupPanelGeometryEntry[] = ['g1', 'g2'].map((groupId, index) => ({
    groupId,
    panelRect: rect(index * 500, 100, 496, 800),
    bodyRect: rect(index * 500, 136, 496, 764)
  }))

  it('does not split from an attached strip even when over is null', () => {
    expect(resolve(panels, { x: 520, y: 115 })).toBeUndefined()
    expect(resolve(panels, { x: 520, y: 400 })).toBe('left')
  })

  it('reserves the drift band in the source pane only', () => {
    expect(resolve(panels, { x: 250, y: 150 })).toBeUndefined()
    expect(resolve(panels, { x: 250, y: 154 })).toBe('up')
    expect(resolve(panels, { x: 750, y: 140 })).toBe('up')
  })
})
