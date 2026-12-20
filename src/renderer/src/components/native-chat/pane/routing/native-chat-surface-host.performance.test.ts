// Perf contract (PR #52724): unrelated app-store publications must perform 0 tab visits
// in NativeChatSurfaceHost's selector regardless of workspace tab count (N=100 vs 10N=1,000),
// while real tab, group, and host changes (including legacy unstamped tabs) still select correctly.

import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { useAppStore } from '@/store'
import { createNativeChatSurfaceEntriesSelector } from './NativeChatSurfaceHost'
import type { NativeChatTileTarget } from './native-chat-tile-targets'

type AppStoreState = ReturnType<typeof useAppStore.getState>

function makeChatTab(
  id: string,
  worktreeId: string,
  groupId: string,
  executionHostId?: ExecutionHostId
): Tab {
  return {
    id,
    entityId: `session-${id}`,
    worktreeId,
    groupId,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    ...(executionHostId ? { executionHostId } : {}),
    createdAt: 1
  }
}

function createCountingTabs(tabs: Tab[]): { tabs: Tab[]; visits: () => number; reset: () => void } {
  let count = 0
  const proxy = new Proxy(tabs, {
    get(target, prop) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        count += 1
        return target[Number(prop)]
      }
      if (prop === 'length') {
        return target.length
      }
      if (prop === Symbol.iterator) {
        return function* () {
          for (let index = 0; index < target.length; index += 1) {
            count += 1
            yield target[index]!
          }
        }
      }
      return undefined
    }
  })
  return {
    tabs: proxy,
    visits: () => count,
    reset: () => {
      count = 0
    }
  }
}

function makeState(
  worktreeId: string,
  tabs: Tab[],
  groups: TabGroup[],
  activeGroupId: string,
  activeWorkspaceExecutionHostId: ExecutionHostId | null = LOCAL_EXECUTION_HOST_ID
): AppStoreState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow store state for selector perf contract.
  return {
    unifiedTabsByWorktree: { [worktreeId]: tabs },
    groupsByWorktree: { [worktreeId]: groups },
    activeGroupIdByWorktree: { [worktreeId]: activeGroupId },
    activePendingCreationId: null,
    pendingWorktreeCreations: {},
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogHydrated: true,
    settings: {},
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    removedRuntimeEnvironmentIds: new Set<string>(),
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId
  } as unknown as AppStoreState
}

describe('NativeChatSurfaceHost selector perf contract', () => {
  it.each([100, 1000])(
    'performs 0 tab visits across 200 unrelated store publications with %i workspace tabs',
    (tabCount) => {
      const worktreeId = 'wt-1'
      const groupId = 'group-1'
      const rawTabs = Array.from({ length: tabCount }, (_, index) =>
        makeChatTab(`tab-${index}`, worktreeId, groupId, LOCAL_EXECUTION_HOST_ID)
      )
      const tracked = createCountingTabs(rawTabs)
      const groups: TabGroup[] = [
        { id: groupId, worktreeId, activeTabId: `tab-${tabCount - 1}`, tabOrder: [] }
      ]
      const select = createNativeChatSurfaceEntriesSelector()

      const baseState = makeState(worktreeId, tracked.tabs, groups, groupId)
      const first = select(baseState, worktreeId, true)
      expect(first).toHaveLength(1)
      expect(first[0]?.tab.id).toBe(`tab-${tabCount - 1}`)

      tracked.reset()
      for (let i = 0; i < 200; i += 1) {
        const nextState = { ...baseState }
        const same = select(nextState, worktreeId, true)
        expect(same).toBe(first)
      }
      expect(tracked.visits()).toBe(0)
    }
  )

  it.each([100, 1000])(
    'selects tiled Home tabs without traversing unchanged arrays with %i tabs',
    (count) => {
      const firstTabs = createCountingTabs(
        Array.from({ length: count }, (_, index) =>
          makeChatTab(`a-${index}`, 'a', 'group-a', LOCAL_EXECUTION_HOST_ID)
        )
      )
      const secondTabs = createCountingTabs(
        Array.from({ length: count }, (_, index) =>
          makeChatTab(`b-${index}`, 'b', 'group-b', LOCAL_EXECUTION_HOST_ID)
        )
      )
      const state = makeState('a', firstTabs.tabs, [], 'group-a')
      state.unifiedTabsByWorktree = { a: firstTabs.tabs, b: secondTabs.tabs }
      const targets: NativeChatTileTarget[] = [
        {
          worktreeId: 'a',
          homeTabId: `a-${count - 1}`,
          paneId: 'pane-a',
          hostId: LOCAL_EXECUTION_HOST_ID
        },
        {
          worktreeId: 'b',
          homeTabId: `b-${count - 1}`,
          paneId: 'pane-b',
          hostId: LOCAL_EXECUTION_HOST_ID
        }
      ]
      const select = createNativeChatSurfaceEntriesSelector()
      const first = select(state, 'a', true, targets, 'pane-b')
      expect(
        first.map((entry) => [entry.tab.id, entry.tilePaneId, entry.isFocusedGroup, entry.owner])
      ).toEqual([
        [`a-${count - 1}`, 'pane-a', false, 'local'],
        [`b-${count - 1}`, 'pane-b', true, 'local']
      ])
      firstTabs.reset()
      secondTabs.reset()
      for (let index = 0; index < 200; index++) {
        expect(select({ ...state }, 'a', true, targets, 'pane-b')).toBe(first)
      }
      expect(firstTabs.visits() + secondTabs.visits()).toBe(0)
      expect(
        select(state, 'a', true, targets, 'pane-a').map((entry) => entry.isFocusedGroup)
      ).toEqual([true, false])
    }
  )

  it('updates selection on real tab, group, focus, and handoff changes while preserving identity on sibling writes', () => {
    const worktreeId = 'wt-main'
    const handoffWorktreeId = 'wt-handoff'
    const group1 = 'group-1'
    const group2 = 'group-2'
    const tabA = makeChatTab('tab-a', worktreeId, group1, LOCAL_EXECUTION_HOST_ID)
    const tabB = makeChatTab('tab-b', worktreeId, group2, LOCAL_EXECUTION_HOST_ID)
    const siblingTab = makeChatTab('tab-sibling', worktreeId, group1, LOCAL_EXECUTION_HOST_ID)
    const handoffTab = makeChatTab(
      'tab-handoff',
      handoffWorktreeId,
      'group-h',
      LOCAL_EXECUTION_HOST_ID
    )

    const groups: TabGroup[] = [
      { id: group1, worktreeId, activeTabId: tabA.id, tabOrder: [tabA.id, siblingTab.id] },
      { id: group2, worktreeId, activeTabId: tabB.id, tabOrder: [tabB.id] }
    ]
    const select = createNativeChatSurfaceEntriesSelector()

    const state1 = makeState(worktreeId, [tabA, tabB, siblingTab], groups, group1)
    const first = select(state1, worktreeId, true)
    expect(first.map((entry) => [entry.tab.id, entry.groupId, entry.isFocusedGroup])).toEqual([
      ['tab-a', group1, true],
      ['tab-b', group2, false]
    ])

    // Sibling tab update replaces the bucket array while keeping shown tab refs unchanged.
    const state2 = makeState(
      worktreeId,
      [tabA, tabB, { ...siblingTab, label: 'renamed' }],
      groups,
      group1
    )
    expect(select(state2, worktreeId, true)).toBe(first)

    // Group focus change updates isFocusedGroup.
    const state3 = makeState(worktreeId, [tabA, tabB, siblingTab], groups, group2)
    const focusedChanged = select(state3, worktreeId, true)
    expect(focusedChanged).not.toBe(first)
    expect(focusedChanged.map((entry) => [entry.groupId, entry.isFocusedGroup])).toEqual([
      [group1, false],
      [group2, true]
    ])

    // Active tab switch in group1 updates the selected tab.
    const switchedGroups: TabGroup[] = [
      { id: group1, worktreeId, activeTabId: siblingTab.id, tabOrder: [tabA.id, siblingTab.id] },
      groups[1]!
    ]
    const switched = select(
      makeState(worktreeId, [tabA, tabB, siblingTab], switchedGroups, group1),
      worktreeId,
      true
    )
    expect(switched.map((entry) => entry.tab.id)).toEqual(['tab-sibling', 'tab-b'])

    // Distinct pending-creation handoff adds the handoff worktree entry.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow store state for handoff selection test.
    const handoffState = {
      ...state1,
      unifiedTabsByWorktree: {
        ...state1.unifiedTabsByWorktree,
        [handoffWorktreeId]: [handoffTab]
      },
      groupsByWorktree: {
        ...state1.groupsByWorktree,
        [handoffWorktreeId]: [
          {
            id: 'group-h',
            worktreeId: handoffWorktreeId,
            activeTabId: handoffTab.id,
            tabOrder: [handoffTab.id]
          }
        ]
      },
      activeGroupIdByWorktree: {
        ...state1.activeGroupIdByWorktree,
        [handoffWorktreeId]: 'group-h'
      },
      activePendingCreationId: 'pending-1',
      pendingWorktreeCreations: {
        'pending-1': { chatInputHandedOff: true, worktreeId: handoffWorktreeId }
      }
    } as unknown as AppStoreState
    const withHandoff = select(handoffState, worktreeId, true)
    expect(
      withHandoff.map((entry) => [entry.tab.id, entry.preparingHandoff, entry.handoffId])
    ).toEqual([
      ['tab-a', false, null],
      ['tab-b', false, null],
      ['tab-handoff', true, 'pending-1']
    ])

    const tiled = select(
      handoffState,
      worktreeId,
      true,
      [{ worktreeId, homeTabId: tabA.id, paneId: 'pane-a', hostId: LOCAL_EXECUTION_HOST_ID }],
      'pane-a'
    )
    expect(
      tiled.map((entry) => [
        entry.tab.id,
        entry.isActive,
        entry.isFocusedGroup,
        entry.preparingHandoff,
        entry.handoffId
      ])
    ).toEqual([
      ['tab-a', true, true, false, null],
      ['tab-handoff', false, false, true, 'pending-1']
    ])
    const overlapping = select(
      handoffState,
      handoffWorktreeId,
      true,
      [
        {
          worktreeId: handoffWorktreeId,
          homeTabId: handoffTab.id,
          paneId: 'pane-h',
          hostId: LOCAL_EXECUTION_HOST_ID
        }
      ],
      'pane-h'
    )
    expect(
      overlapping.map((entry) => [
        entry.tab.id,
        entry.isActive,
        entry.isFocusedGroup,
        entry.preparingHandoff,
        entry.handoffId
      ])
    ).toEqual([['tab-handoff', true, true, true, 'pending-1']])
  })

  it('recomputes host changes for stamped tabs and legacy unstamped tabs when only activeWorkspaceExecutionHostId changes', () => {
    const worktreeId = 'wt-host'
    const groupId = 'group-1'
    const legacyTab = makeChatTab('tab-legacy', worktreeId, groupId)
    const groups: TabGroup[] = [
      { id: groupId, worktreeId, activeTabId: legacyTab.id, tabOrder: [] }
    ]
    const select = createNativeChatSurfaceEntriesSelector()

    const localState = makeState(worktreeId, [legacyTab], groups, groupId, LOCAL_EXECUTION_HOST_ID)
    const first = select(localState, worktreeId, true)
    expect(first).toHaveLength(1)
    expect(first[0]?.owner).toBe(LOCAL_EXECUTION_HOST_ID)

    // Changing only activeWorkspaceExecutionHostId (with all catalog inputs untouched) must invalidate legacy tabs.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: synthetic remote host id for test.
    const remoteHost = 'runtime:env-1' as ExecutionHostId
    const hostSelectionChangedState = {
      ...localState,
      activeWorkspaceExecutionHostId: remoteHost
    }
    const second = select(hostSelectionChangedState, worktreeId, true)
    expect(second).not.toBe(first)
    expect(second[0]?.owner).toBe(remoteHost)

    // Stamped tab host changes also update the selected owner.
    const stampedLocal = makeChatTab('tab-stamped', worktreeId, groupId, LOCAL_EXECUTION_HOST_ID)
    const stampedRemote = makeChatTab('tab-stamped', worktreeId, groupId, remoteHost)
    const stampedGroups: TabGroup[] = [
      { id: groupId, worktreeId, activeTabId: stampedLocal.id, tabOrder: [] }
    ]
    const stampedFirst = select(
      makeState(worktreeId, [stampedLocal], stampedGroups, groupId, LOCAL_EXECUTION_HOST_ID),
      worktreeId,
      true
    )
    expect(stampedFirst[0]?.owner).toBe(LOCAL_EXECUTION_HOST_ID)

    const stampedSecond = select(
      makeState(worktreeId, [stampedRemote], stampedGroups, groupId, LOCAL_EXECUTION_HOST_ID),
      worktreeId,
      true
    )
    expect(stampedSecond).not.toBe(stampedFirst)
    expect(stampedSecond[0]?.owner).toBe(remoteHost)

    // Hiding the terminal view clears cached entries and returns empty.
    expect(select(hostSelectionChangedState, worktreeId, false)).toEqual([])
  })
})
