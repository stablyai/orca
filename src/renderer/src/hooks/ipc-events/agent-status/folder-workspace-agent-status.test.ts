import { expect, it } from 'vitest'
import { resolvePaneKey } from '@/lib/agent-status/ownership/agent-status-pane-ownership'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  createAgentStatusPaneRoutingIndex,
  resolvePaneKeyFromRoutingIndex
} from './agent-status-pane-routing-index'
import { collectDueUnloadedTabsForStoreUpdate } from './agent-status-unloaded-panes'
import { resolveFallbackAgentStatusOwnership } from './agent-status-routing'

const initial = useAppStore.getInitialState()
const folder = makeFolderWorkspace()
const worktreeId = 'folder:folder-1'
const paneKey = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
const group: ProjectGroup = {
  id: folder.projectGroupId,
  name: 'Project',
  parentPath: folder.folderPath,
  parentGroupId: null,
  connectionId: 'ssh-a',
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

it('routes a mounted folder pane on its SSH connection in live and indexed ownership', () => {
  const state = {
    ...initial,
    folderWorkspaces: [makeFolderWorkspace({ connectionId: 'ssh-a' })],
    tabsByWorktree: { [worktreeId]: [makeTab({ id: 'tab-1', worktreeId })] }
  }
  const partial = {
    ...state,
    folderWorkspaces: [makeFolderWorkspace({ executionHostId: 'local' })]
  }
  const local = { ...partial, projectGroups: [{ ...group, connectionId: null }] }
  expect([
    resolvePaneKey(state, paneKey),
    resolvePaneKeyFromRoutingIndex(createAgentStatusPaneRoutingIndex(state), paneKey),
    resolvePaneKey(partial, paneKey),
    resolvePaneKeyFromRoutingIndex(createAgentStatusPaneRoutingIndex(partial), paneKey),
    resolvePaneKey(local, paneKey),
    resolvePaneKeyFromRoutingIndex(createAgentStatusPaneRoutingIndex(local), paneKey)
  ]).toMatchObject([
    { exists: true, repoConnectionId: 'ssh-a', repoConnectionResolved: true },
    { exists: true, repoConnectionId: 'ssh-a', repoConnectionResolved: true },
    { exists: true, repoConnectionResolved: false },
    { exists: true, repoConnectionResolved: false },
    { exists: true, repoConnectionId: null, repoConnectionResolved: true },
    { exists: true, repoConnectionId: null, repoConnectionResolved: true }
  ])
})

it('attributes runtime-backed status for an unplaced pane as its folder and group hydrate', () => {
  const before = { ...initial, projectGroups: [group] }
  const hydrated = { ...before, folderWorkspaces: [folder] }
  const data: AgentStatusIpcPayload = {
    paneKey,
    worktreeId,
    terminalHandle: 'runtime-terminal',
    connectionId: 'ssh-a',
    state: 'working',
    prompt: '',
    receivedAt: 10,
    stateStartedAt: 9
  }
  const relocated = { ...hydrated, projectGroups: [{ ...group, connectionId: 'ssh-b' }] }
  const folderFirst = { ...initial, folderWorkspaces: [folder] }
  const folderFirstIndex = createAgentStatusPaneRoutingIndex(folderFirst)
  createAgentStatusPaneRoutingIndex(before)
  expect([
    resolveFallbackAgentStatusOwnership(data, undefined, folderFirstIndex),
    resolveFallbackAgentStatusOwnership(
      { ...data, ownerWindowClosed: true },
      undefined,
      folderFirstIndex
    ),
    resolveFallbackAgentStatusOwnership(
      data,
      undefined,
      createAgentStatusPaneRoutingIndex(hydrated)
    ),
    resolveFallbackAgentStatusOwnership(
      { ...data, connectionId: 'ssh-b' },
      undefined,
      createAgentStatusPaneRoutingIndex(relocated)
    )
  ]).toEqual([
    null,
    { owningWorktreeId: worktreeId, repoConnectionId: 'ssh-a', repoConnectionResolved: true },
    { owningWorktreeId: worktreeId, repoConnectionId: 'ssh-a', repoConnectionResolved: true },
    { owningWorktreeId: worktreeId, repoConnectionId: 'ssh-b', repoConnectionResolved: true }
  ])
})

it('marks unloaded runtime-backed tabs due on either folder or project-group catalog hydration', () => {
  const unloaded = new Map([
    ['tab-1', new Map([[paneKey, { announce: false, runtimeWorktreeId: worktreeId }]])]
  ])
  const withGroup = { ...initial, projectGroups: [group] }
  const withFolder = { ...initial, folderWorkspaces: [folder] }
  const hydrated = { ...withGroup, folderWorkspaces: [folder] }
  expect([
    [...collectDueUnloadedTabsForStoreUpdate(unloaded, hydrated, withGroup)],
    [...collectDueUnloadedTabsForStoreUpdate(unloaded, hydrated, withFolder)]
  ]).toEqual([['tab-1'], ['tab-1']])
})
