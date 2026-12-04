import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createWorkspaceChatSplitSelector, type WorkspaceChatSplit } from './workspace-chat-split'

const split: WorkspaceChatSplit = {
  direction: 'horizontal',
  panes: [
    { worktreeId: 'first', tabId: 'chat-a', owner: 'local' },
    { worktreeId: 'folder:second', tabId: 'chat-b', owner: 'local' }
  ]
}

function makeState(): AppState {
  const tabs: Tab[] = split.panes.map((pane) => ({
    id: pane.tabId,
    entityId: `session-${pane.tabId}`,
    worktreeId: pane.worktreeId,
    groupId: `group-${pane.tabId}`,
    executionHostId: pane.owner,
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    label: pane.tabId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }))
  return {
    ...useAppStore.getInitialState(),
    activeView: 'terminal',
    activeWorktreeId: 'first',
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: 'local',
    unifiedTabsByWorktree: Object.fromEntries(tabs.map((tab) => [tab.worktreeId, [tab]])),
    groupsByWorktree: Object.fromEntries(
      tabs.map((tab) => [
        tab.worktreeId,
        [
          {
            id: tab.groupId,
            worktreeId: tab.worktreeId,
            activeTabId: tab.id,
            tabOrder: [tab.id]
          }
        ]
      ])
    ),
    activeGroupIdByWorktree: Object.fromEntries(tabs.map((tab) => [tab.worktreeId, tab.groupId]))
  }
}

describe('workspace chat split ownership', () => {
  it('never replaces a pinned chat with a newly selected tab or a different host', () => {
    const state = makeState()
    const select = createWorkspaceChatSplitSelector(split)
    expect(select(state)?.map((entry) => [entry.tab.entityId, entry.owner])).toEqual([
      ['session-chat-a', 'local'],
      ['session-chat-b', 'local']
    ])
    const tab = state.unifiedTabsByWorktree['folder:second']![0]!
    for (const changed of [
      { ...tab, executionHostId: 'runtime:other' as const },
      { ...tab, id: 'replacement' },
      { ...tab, worktreeId: 'different-workspace' },
      { ...tab, groupId: 'different-group' },
      { ...tab, contentType: 'terminal' as const }
    ]) {
      expect(
        select({
          ...state,
          unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, 'folder:second': [changed] }
        })
      ).toBeNull()
    }
    expect(
      select({
        ...state,
        unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, 'folder:second': [] }
      })
    ).toBeNull()
  })

  it('keeps the two conversation identities while focus moves to a folder workspace', () => {
    const state = makeState()
    const select = createWorkspaceChatSplitSelector(split)
    const before = select(state)!
    const after = select({ ...state, activeWorktreeId: null, activeWorkspaceKey: 'folder:second' })!
    expect(after.map((entry) => entry.tab.id)).toEqual(['chat-a', 'chat-b'])
    expect(after.map((entry) => entry.isFocusedGroup)).toEqual([false, true])
    expect(after.map((entry) => entry.anchorGroupId)).toEqual(
      before.map((entry) => entry.anchorGroupId)
    )
    expect(select({ ...state, activeWorktreeId: 'unrelated' })).toBeNull()
    expect(select({ ...state, activePendingCreationId: 'pending' })).toBeNull()
  })
})
