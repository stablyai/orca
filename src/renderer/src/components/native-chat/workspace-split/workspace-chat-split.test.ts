import { describe, expect, it } from 'vitest'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { AppState } from '@/store/types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  createWorkspaceChatSplitSelector,
  selectedWorkspaceChat,
  workspaceChatSplitOwner,
  type WorkspaceChatSplit
} from './workspace-chat-split'

const split: WorkspaceChatSplit = {
  layout: 'horizontal',
  panes: [
    { worktreeId: 'first', tabId: 'chat-a', groupId: 'group-chat-a', owner: 'local' },
    { worktreeId: 'folder:second', tabId: 'chat-b', groupId: 'group-chat-b', owner: 'local' }
  ]
}

function makeState(panes = split.panes): AppState {
  const tabs: Tab[] = panes.map((pane) => ({
    id: pane.tabId,
    entityId: `session-${pane.tabId}`,
    worktreeId: pane.worktreeId,
    groupId: pane.groupId,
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

  it('does not restore a split after a pinned tab moves to another active group', () => {
    const state = makeState()
    const id = 'folder:second'
    const pane = selectedWorkspaceChat(state, id)!
    const select = createWorkspaceChatSplitSelector({ ...split, panes: [split.panes[0]!, pane] })
    expect(select(state)).toHaveLength(2)
    expect(select({ ...state, activeWorktreeId: 'unrelated' })).toBeNull()

    const moved = makeState([split.panes[0]!, { ...pane, groupId: 'destination' }])
    expect(selectedWorkspaceChat(moved, id)?.tabId).toBe(pane.tabId)
    expect(select(moved)).toBeNull()
  })

  it('suspends a pinned chat only while its own checkout is being created', () => {
    const state = makeState()
    const select = createWorkspaceChatSplitSelector(split)
    const creation = makeVisiblePendingWorktreeCreation('retry')
    const pending = (host: 'local' | 'runtime:other') => ({
      ...creation,
      creationId: host === 'local' ? 'retry' : 'other',
      worktreeId: 'first',
      request: { ...creation.request, executionHostId: host }
    })
    const other = pending('runtime:other')
    const remote = { ...state, pendingWorktreeCreations: { other } }
    expect(select(state)).toHaveLength(2)
    expect(select(remote)).toHaveLength(2)
    expect(selectedWorkspaceChat(remote, 'first')?.owner).toBe('local')

    const retry = pending('local')
    const creating = { ...state, pendingWorktreeCreations: { other, retry } }
    expect(select(creating)).toBeNull()
    expect(selectedWorkspaceChat(creating, 'first')).toBeNull()
    expect(
      select({ ...state, pendingWorktreeCreations: { retry: { ...retry, status: 'error' } } })
    ).toHaveLength(2)
    expect(select(state)).toHaveLength(2)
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

  it('excludes shared bot homes on admission and when returning to an existing split', () => {
    const shared = {
      ...split.panes[1]!,
      worktreeId: 'folder:shared~team~home',
      owner: 'runtime:shared-bot-team' as const
    }
    const panes = [split.panes[0]!, shared]
    const state = makeState(panes)
    expect(selectedWorkspaceChat(state, shared.worktreeId)).toBeNull()
    expect(createWorkspaceChatSplitSelector({ ...split, panes })(state)).toBeNull()
  })

  it('distinguishes chat owners even when two paired servers reach the same SSH host', () => {
    const row = { hostId: 'ssh:box' as const }
    const owner = (runtimeOwnerEnvironmentId: string) =>
      workspaceChatSplitOwner({ ...row, runtimeOwnerEnvironmentId }, undefined)
    const pane = { ...split.panes[1]!, owner: 'runtime:server' as const }
    const state = makeState([split.panes[0]!, pane])
    const chat = selectedWorkspaceChat(state, pane.worktreeId)
    expect(chat?.owner).toBe(owner('server'))
    expect(chat?.owner).not.toBe(owner('other'))
    expect(workspaceChatSplitOwner(row, undefined)).toBe('ssh:box')
  })

  it('keeps a paired chat selected by SSH shortcut only when its owner is unambiguous', () => {
    const row = makeWorktree({
      id: 'repo::/workspace',
      repoId: 'repo',
      hostId: 'ssh:box',
      runtimeOwnerEnvironmentId: 'server'
    })
    const pane = { ...split.panes[1]!, worktreeId: row.id, owner: 'runtime:server' as const }
    const panes = [split.panes[0]!, pane]
    const state: AppState = {
      ...makeState(panes),
      activeWorktreeId: row.id,
      activeWorkspaceExecutionHostId: 'ssh:box',
      worktreesByRepo: { repo: [row] }
    }
    const select = createWorkspaceChatSplitSelector({ ...split, panes })
    expect(select(state)?.[1]?.isFocusedGroup).toBe(true)
    expect(selectedWorkspaceChat(state, row.id)).toEqual(pane)
    const twin = { ...row, runtimeOwnerEnvironmentId: 'other' }
    const ambiguous = { ...state, worktreesByRepo: { repo: [row, twin] } }
    expect(select(ambiguous)).toBeNull()
    expect(selectedWorkspaceChat(ambiguous, row.id)).toBeNull()
    expect(select({ ...ambiguous, activeWorkspaceExecutionHostId: pane.owner })).toHaveLength(2)
    expect(
      selectedWorkspaceChat({ ...state, activeWorkspaceExecutionHostId: 'runtime:other' }, row.id)
    ).toBeNull()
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
