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
})
