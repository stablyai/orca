import type { DragEndEvent, DragMoveEvent, DragStartEvent } from '@dnd-kit/core'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { TabDragItemData, TabPaneDropData } from '@/components/tab-group/drag/tab-drag-data'

export const REPO = 'repo-1'
export const WT = `${REPO}::/work/feature`
export const GROUP_A = 'group-a'
export const GROUP_B = 'group-b'

function singleLeaf(leafId: string) {
  return {
    root: { type: 'leaf' as const, leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: {}
  }
}

export function makeTerminalTab(id: string, ordinal: number) {
  return {
    id,
    ptyId: null,
    worktreeId: WT,
    title: `Terminal ${ordinal}`,
    defaultTitle: `Terminal ${ordinal}`,
    customTitle: null,
    color: null,
    sortOrder: ordinal - 1,
    createdAt: ordinal
  }
}

export function makeUnifiedTab(id: string, groupId: string, ordinal: number): Tab {
  return {
    id,
    entityId: id,
    groupId,
    worktreeId: WT,
    contentType: 'terminal',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    label: `Terminal ${ordinal}`,
    customLabel: null,
    color: null,
    sortOrder: ordinal - 1,
    createdAt: ordinal
  }
}

export function seedTwoGroupState(targetStore: ReturnType<typeof createTestStore>) {
  targetStore.setState(targetStore.getInitialState(), true)
  targetStore.setState({
    activeWorktreeId: WT,
    activeTabId: 't1',
    activeTabType: 'terminal',
    repos: [
      {
        id: REPO,
        path: '/work/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      [REPO]: [makeWorktree({ id: WT, repoId: REPO, path: '/work/feature', hostId: 'local' })]
    },
    tabsByWorktree: {
      [WT]: [makeTerminalTab('t1', 1), makeTerminalTab('t2', 2), makeTerminalTab('t3', 3)]
    },
    unifiedTabsByWorktree: {
      [WT]: [
        makeUnifiedTab('t1', GROUP_A, 1),
        makeUnifiedTab('t2', GROUP_A, 2),
        makeUnifiedTab('t3', GROUP_B, 3)
      ]
    },
    groupsByWorktree: {
      [WT]: [
        {
          id: GROUP_A,
          worktreeId: WT,
          activeTabId: 't1',
          tabOrder: ['t1', 't2'],
          recentTabIds: ['t1']
        },
        {
          id: GROUP_B,
          worktreeId: WT,
          activeTabId: 't3',
          tabOrder: ['t3'],
          recentTabIds: ['t3']
        }
      ]
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: GROUP_A },
        second: { type: 'leaf', groupId: GROUP_B }
      }
    },
    activeGroupIdByWorktree: { [WT]: GROUP_A },
    activeTabIdByWorktree: { [WT]: 't1' },
    activeTabTypeByWorktree: { [WT]: 'terminal' },
    terminalLayoutsByTabId: {
      t1: singleLeaf('11111111-1111-4111-8111-111111111111'),
      t2: singleLeaf('22222222-2222-4222-8222-222222222222'),
      t3: singleLeaf('33333333-3333-4333-8333-333333333333')
    }
  })
}

export function normalizedWorkspaceEndState(targetStore: ReturnType<typeof createTestStore>) {
  const s = targetStore.getState()
  return {
    tabIds: (s.tabsByWorktree[WT] ?? [])
      .map((t) => ({ id: t.id, title: t.title }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    unified: (s.unifiedTabsByWorktree[WT] ?? [])
      .map((t) => ({
        id: t.id,
        groupId: t.groupId,
        contentType: t.contentType
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    groups: (s.groupsByWorktree[WT] ?? []).map((g) => ({
      id: g.id,
      activeTabId: g.activeTabId,
      tabOrder: g.tabOrder
    })),
    activeGroupId: s.activeGroupIdByWorktree[WT],
    activeTabId: s.activeTabId,
    activeTabIdByWorktree: s.activeTabIdByWorktree[WT],
    activeTabType: s.activeTabType,
    activeTabTypeByWorktree: s.activeTabTypeByWorktree[WT]
  }
}

export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

function makeDragEvent(
  activeData: TabDragItemData,
  overData: TabDragItemData | TabPaneDropData | null,
  overRect = { left: 200, top: 0, width: 100, height: 32, right: 300, bottom: 32 }
) {
  return {
    activatorEvent: new PointerEvent('pointerdown'),
    active: {
      id: activeData.unifiedTabId,
      data: { current: activeData },
      rect: { current: { initial: null, translated: null } }
    },
    collisions: null,
    delta: { x: 200, y: 0 },
    over: overData
      ? {
          id: 'unifiedTabId' in overData ? overData.unifiedTabId : `pane:${overData.groupId}`,
          data: { current: overData },
          rect: overRect,
          disabled: false
        }
      : null
  }
}

export function tabDragData(id: string, groupId: string, ordinal: number): TabDragItemData {
  return {
    kind: 'tab',
    unifiedTabId: id,
    visibleTabId: id,
    groupId,
    worktreeId: WT,
    tabType: 'terminal',
    label: `Terminal ${ordinal}`
  }
}

export function dragStartEvent(activeData: TabDragItemData): DragStartEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal dnd-kit DragStartEvent fixture; useTabDragSplit reads only active.data.current.
  return makeDragEvent(activeData, null) as unknown as DragStartEvent
}

export function dragMoveEvent(
  activeData: TabDragItemData,
  overData: TabDragItemData | TabPaneDropData | null
): DragMoveEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal dnd-kit DragMoveEvent fixture; useTabDragSplit reads only active/over/delta.
  return makeDragEvent(activeData, overData) as unknown as DragMoveEvent
}

export function dragEndEvent(
  activeData: TabDragItemData,
  overData: TabDragItemData | TabPaneDropData | null
): DragEndEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal dnd-kit DragEndEvent fixture; commitTabDragDrop reads only active/over/rect.
  return makeDragEvent(activeData, overData) as unknown as DragEndEvent
}
