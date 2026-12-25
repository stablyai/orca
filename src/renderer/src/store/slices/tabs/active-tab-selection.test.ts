import { expect, it } from 'vitest'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { selectFrontTab } from './active-tab-selection'

it('finds the focused Git chat when selection uses the scoped workspace key', () => {
  const worktreeId = 'repo::/project'
  const chat: Tab = {
    id: 'chat-tab',
    entityId: 'session',
    groupId: 'focused',
    worktreeId,
    executionHostId: 'runtime:remote',
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  const state = {
    activeView: 'terminal',
    activeWorkspaceKey: worktreeWorkspaceKey(worktreeId),
    activeWorktreeId: worktreeId,
    activeGroupIdByWorktree: { [worktreeId]: 'focused' },
    groupsByWorktree: {
      [worktreeId]: [{ id: 'focused', worktreeId, activeTabId: 'chat-tab', tabOrder: ['chat-tab'] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: [chat] }
  }

  expect(selectFrontTab(state)?.id).toBe('chat-tab')
  expect(selectFrontTab({ ...state, activeView: 'tasks' })).toBeNull()
})
