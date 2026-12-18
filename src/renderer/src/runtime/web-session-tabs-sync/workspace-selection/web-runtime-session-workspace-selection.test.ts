// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  restoreActiveWorkspaceSelection,
  selectWebRuntimeSessionWorktree
} from './web-runtime-session-workspace-selection'

const wt = makeWorktree({
  id: 'repo-b::/repo-b/feat',
  repoId: 'repo-b',
  path: '/repo-b/feat',
  hostId: toRuntimeExecutionHostId('env-1')
})

beforeEach(() =>
  useAppStore.setState({
    worktreesByRepo: { 'repo-b': [wt] },
    activeRepoId: 'repo-a',
    activeWorktreeId: null,
    activeWorkspaceKey: null
  })
)
afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it('restores the active repo when a failed create rolls back to no workspace', () => {
  const rollback = selectWebRuntimeSessionWorktree(wt.id, 'env-1')
  expect(useAppStore.getState().activeRepoId).toBe('repo-b')
  restoreActiveWorkspaceSelection(rollback)

  expect(useAppStore.getState().activeWorktreeId).toBeNull()
  expect(useAppStore.getState().activeRepoId).toBe('repo-a')
})

it('keeps a repo the user picked while the failed create was in flight', () => {
  const rollback = selectWebRuntimeSessionWorktree(wt.id, 'env-1')
  // As Add repo, then Skip does during the create.
  useAppStore.getState().setActiveRepo('repo-c')
  restoreActiveWorkspaceSelection(rollback)

  expect(useAppStore.getState().activeWorktreeId).toBeNull()
  expect(useAppStore.getState().activeRepoId).toBe('repo-c')
})
