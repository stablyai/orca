import { expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeRuntimeOwnedWorktree } from '@/store/slices/worktrees/worktree-owner.test-fixture'
import { useAppStore } from '@/store'
import { pluginChatOpenWasSuperseded } from './plugin-chat-open-intent'
import { resolvePluginChatWorkspace } from './plugin-chat-workspace'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

it('refuses ambiguous workspace twins and uses the paired owner for a nested SSH worktree', () => {
  const id = 'repo::/sample'
  const folder = makeFolderWorkspace({ id: 'sample', executionHostId: 'local' })
  const folderTwins = {
    worktreesByRepo: {},
    folderWorkspaces: [folder, { ...folder, executionHostId: 'runtime:fixture' as const }],
    projectGroups: []
  }
  expect(resolvePluginChatWorkspace(folderTwins, 'folder:sample')).toBe('ambiguous')
  expect(resolvePluginChatWorkspace(folderTwins, 'local|folder:sample')).toEqual({
    id: 'folder:sample',
    hostId: 'local'
  })
  expect(resolvePluginChatWorkspace(folderTwins, 'runtime:fixture|folder:sample')).toEqual({
    id: 'folder:sample',
    hostId: 'runtime:fixture'
  })
  expect(resolvePluginChatWorkspace(folderTwins, 'runtime:other|folder:sample')).toBeNull()
  const local = makeWorktree({ id, repoId: 'repo' })
  const paired = makeRuntimeOwnedWorktree({ id, repoId: 'paired', hostId: 'ssh:nested' }, 'fixture')
  expect(
    resolvePluginChatWorkspace(
      {
        worktreesByRepo: { repo: [local], paired: [paired] },
        folderWorkspaces: [],
        projectGroups: []
      },
      id
    )
  ).toBe('ambiguous')
  expect(
    resolvePluginChatWorkspace(
      { worktreesByRepo: { paired: [paired] }, folderWorkspaces: [], projectGroups: [] },
      id
    )
  ).toEqual({ id, hostId: 'runtime:fixture' })
  expect(
    resolvePluginChatWorkspace(
      { worktreesByRepo: {}, folderWorkspaces: [folder], projectGroups: [] },
      folderWorkspaceKey('sample')
    )
  ).toEqual({ id: folderWorkspaceKey('sample'), hostId: 'local' })
})

it('a newer tab pick in the starting workspace supersedes a cross-workspace recovery', () => {
  const state = useAppStore.getInitialState()
  const workspace = 'repo::/starting'
  const group = {
    id: 'group',
    worktreeId: workspace,
    activeTabId: 'tab-a',
    tabOrder: ['tab-a', 'tab-b']
  }
  const tabs = ['tab-a', 'tab-b'].map((id) => ({
    id,
    entityId: id,
    worktreeId: workspace,
    groupId: group.id,
    contentType: 'agent-session' as const,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }))
  const initial = {
    ...state,
    activeWorktreeId: workspace,
    activeView: 'terminal' as const,
    groupsByWorktree: { [workspace]: [group] },
    activeGroupIdByWorktree: { [workspace]: group.id },
    unifiedTabsByWorktree: { [workspace]: tabs }
  }
  const superseded = pluginChatOpenWasSuperseded(
    initial,
    { id: 'repo::/target', hostId: 'local' },
    'target-chat'
  )
  expect(superseded(initial)).toBe(false)
  expect(superseded({ ...initial, unifiedTabsByWorktree: {} })).toBe(false)
  const emptied = {
    ...initial,
    groupsByWorktree: { [workspace]: [{ ...group, activeTabId: null }] },
    unifiedTabsByWorktree: {}
  }
  expect(superseded(emptied)).toBe(true)
  expect(superseded(emptied, initial, true)).toBe(false)
  expect(
    pluginChatOpenWasSuperseded(
      emptied,
      { id: 'repo::/target', hostId: 'local' },
      'target-chat'
    )(initial)
  ).toBe(true)
  expect(
    superseded({
      ...initial,
      groupsByWorktree: { [workspace]: [{ ...group, activeTabId: 'tab-b' }] }
    })
  ).toBe(true)
  expect(superseded({ ...initial, activeWorktreeId: 'repo::/another' })).toBe(true)
})
