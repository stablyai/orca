import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  forgetWorktreeSleepIntent,
  hasWorktreeSleepIntent,
  markWorktreeSleepIntent
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { removeWorkspaceChatSplitPane } from './workspace-chat-split-actions'
import {
  createWorkspaceChatSplitSelector,
  selectedWorkspaceChat,
  useWorkspaceChatSplitStore,
  type WorkspaceChatSplit
} from './workspace-chat-split'

const split: WorkspaceChatSplit = {
  layout: 'horizontal',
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
  it('hides the split when a workspace or just its pinned tab moves to another window', () => {
    const state = makeState()
    const key = workspaceIdentityOf('local', 'folder:second')
    const select = (tabIds: string[]) =>
      createWorkspaceChatSplitSelector(split, {
        claims: [],
        ownerByWorkspace: {},
        splitByWorkspace: { [key]: [{ windowKey: 'secondary', tabIds }] }
      })(state)
    expect(select(['unrelated'])).toHaveLength(2)
    expect(select(['chat-b'])).toBeNull()
    expect(
      createWorkspaceChatSplitSelector(split, {
        claims: [],
        ownerByWorkspace: { [key]: 'secondary' }
      })(state)
    ).toBeNull()
  })

  it('rejects a chat from another host only for the active workspace', () => {
    const state = makeState()
    state.activeWorkspaceExecutionHostId = 'runtime:other'
    expect(selectedWorkspaceChat(state, 'first')).toBeNull()
    expect(selectedWorkspaceChat(state, 'folder:second')).toEqual(split.panes[1])
  })

  it('accepts a paired SSH alias only when both host IDs identify the same workspace', () => {
    const state = makeState()
    const remote = { ...split.panes[0]!, owner: 'runtime:server' as const }
    const tab = state.unifiedTabsByWorktree.first![0]!
    state.unifiedTabsByWorktree.first = [{ ...tab, executionHostId: remote.owner }]
    state.activeWorkspaceExecutionHostId = 'ssh:target'
    const row = makeWorktree({
      id: 'first',
      repoId: 'repo',
      hostId: 'ssh:target',
      runtimeOwnerEnvironmentId: 'server'
    })
    const select = createWorkspaceChatSplitSelector({ ...split, panes: [remote, split.panes[1]!] })
    state.worktreesByRepo = { repo: [row] }
    expect(selectedWorkspaceChat(state, 'first')).toEqual(remote)
    expect(select(state)?.[0]?.owner).toBe('runtime:server')
    for (const twin of [
      { ...row, hostId: 'ssh:other' as const },
      { ...row, runtimeOwnerEnvironmentId: 'other' }
    ]) {
      state.worktreesByRepo = { repo: [row, twin] }
      expect(selectedWorkspaceChat(state, 'first')).toBeNull()
      expect(select(state)).toBeNull()
    }
  })

  it('keeps the next workspace asleep until it is explicitly opened', () => {
    const previous = useAppStore.getState()
    const previousSplit = useWorkspaceChatSplitStore.getState()
    const target = 'folder:second'
    const state = makeState()
    state.folderWorkspaces = [makeFolderWorkspace({ id: 'second', executionHostId: 'local' })]
    useAppStore.setState(state, true)
    useWorkspaceChatSplitStore.setState({ split })
    markWorktreeSleepIntent(target)
    try {
      removeWorkspaceChatSplitPane(createWorkspaceChatSplitSelector(split)(state)![0]!)
      expect(useAppStore.getState().activeWorktreeId).toBe(target)
      expect(hasWorktreeSleepIntent(target)).toBe(true)
      useAppStore.getState().setActiveFolderWorkspace('second', 'local')
      expect(hasWorktreeSleepIntent(target)).toBe(false)
    } finally {
      forgetWorktreeSleepIntent(target)
      useWorkspaceChatSplitStore.setState(previousSplit)
      useAppStore.setState(previous, true)
    }
  })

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

  it('keeps a remote chat on its recorded host while the other pane is local', () => {
    const state = makeState()
    const remote = { ...split.panes[1]!, tabId: 'chat-a', owner: 'runtime:server' as const }
    const tab = state.unifiedTabsByWorktree[remote.worktreeId]![0]!
    state.unifiedTabsByWorktree[remote.worktreeId] = [
      { ...tab, id: remote.tabId, executionHostId: remote.owner }
    ]
    state.groupsByWorktree[remote.worktreeId] = [
      {
        ...state.groupsByWorktree[remote.worktreeId]![0]!,
        activeTabId: remote.tabId,
        tabOrder: [remote.tabId]
      }
    ]
    const select = createWorkspaceChatSplitSelector({ ...split, panes: [split.panes[0]!, remote] })
    expect(select(state)?.map((entry) => entry.owner)).toEqual(['local', 'runtime:server'])
    const entries = select(state)!
    expect(entries[0]!.anchorGroupId).not.toBe(entries[1]!.anchorGroupId)
    const focused: AppState = {
      ...state,
      activeWorktreeId: null,
      activeWorkspaceKey: 'folder:second',
      activeWorkspaceExecutionHostId: remote.owner
    }
    expect(select(focused)?.map((entry) => [entry.owner, entry.isFocusedGroup])).toEqual([
      ['local', false],
      ['runtime:server', true]
    ])
    expect(select({ ...focused, activeWorkspaceExecutionHostId: 'runtime:other' })).toBeNull()
  })
})
