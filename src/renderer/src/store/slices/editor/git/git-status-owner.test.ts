// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import { refreshGitStatusForWorktree } from '@/components/right-sidebar/source-control/sync/git-status-refresh'
import { buildWorktreeRenameState } from '../../worktrees/session/worktree-identity-rename-state'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'

it('updates the accepted snapshot owner even when status rows are unchanged', () => {
  const store = createEditorTabsStore()
  const id = 'workspace-fixture'
  const status: GitStatusResult = {
    entries: [{ path: 'fixture.txt', status: 'modified', area: 'unstaged' }],
    conflictOperation: 'unknown'
  }
  const remote = toRuntimeExecutionHostId('fixture-host')
  const setStatus = store.getState().setGitStatus
  setStatus(id, status, remote)
  const rows = store.getState().gitStatusByWorktree[id]
  expect(store.getState().gitStatusOwnerByWorktree[id]).toBe(remote)
  setStatus(id, status, LOCAL_EXECUTION_HOST_ID)
  expect(store.getState().gitStatusByWorktree[id]).toBe(rows)
  expect(store.getState().gitStatusOwnerByWorktree[id]).toBe(LOCAL_EXECUTION_HOST_ID)
  setStatus(id, status, null)
  expect(store.getState().gitStatusByWorktree[id]).toBe(rows)
  expect(store.getState().gitStatusOwnerByWorktree[id]).toBeUndefined()
})

it('carries capped status, rows and source owner to the renamed worktree', () => {
  const store = createEditorTabsStore()
  const oldId = 'repo-1::/repo/topic'
  const newId = 'repo-1::/repo/renamed'
  const entries: GitStatusEntry[] = [{ path: 'partial.ts', status: 'modified', area: 'unstaged' }]
  store.setState({ lastVisitedAtByWorktreeId: {}, everActivatedWorktreeIds: new Set() })
  store
    .getState()
    .setGitStatus(oldId, { entries, conflictOperation: 'unknown', didHitLimit: true }, 'local')

  store.setState((state) => buildWorktreeRenameState(state, oldId, newId))

  const state = store.getState()
  expect(state.gitStatusHugeByWorktree).toEqual({
    [newId]: { limit: 1, revalidateAfterRename: true }
  })
  expect(state.gitStatusByWorktree).toEqual({ [newId]: entries })
  expect(state.gitStatusOwnerByWorktree).toEqual({ [newId]: 'local' })

  state.consumeGitStatusRenameRevalidation(newId, toRuntimeExecutionHostId('fixture-host'))
  expect(store.getState().gitStatusHugeByWorktree[newId]).toEqual({
    limit: 1,
    revalidateAfterRename: true
  })
  state.consumeGitStatusRenameRevalidation(newId, 'local')
  expect(store.getState().gitStatusHugeByWorktree[newId]).toEqual({ limit: 1 })
  expect(store.getState().gitStatusByWorktree[newId]).toEqual(entries)
  store.setState((current) => buildWorktreeRenameState(current, newId, oldId))
  store
    .getState()
    .setGitStatus(oldId, { entries, conflictOperation: 'unknown', didHitLimit: true }, 'local')
  expect(store.getState().gitStatusHugeByWorktree[oldId]).toEqual({ limit: 1 })
  store.getState().setGitStatus(oldId, { entries, conflictOperation: 'unknown' }, 'local')
  expect(store.getState().gitStatusHugeByWorktree[oldId]).toBeUndefined()
})

const statusWithPaths = (...paths: string[]): GitStatusResult => ({
  entries: paths.map((path) => ({ path, area: 'unstaged', status: 'modified' })),
  conflictOperation: 'unknown'
})

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('ignores a late Git snapshot from a removed same-host worktree instance', async () => {
  const pendingStatus = Promise.withResolvers<GitStatusResult>()
  const dispatched = Promise.withResolvers<void>()
  let request = pendingStatus.promise
  vi.stubGlobal('api', {
    git: {
      status: () => {
        dispatched.resolve()
        return request
      },
      cancelStatus: async () => {}
    },
    worktrees: { updateMeta: async () => {} }
  })
  const repo: Repo = { ...TEST_REPO, executionHostId: LOCAL_EXECUTION_HOST_ID }
  const original = makeWorktree({
    id: `${repo.id}::/repo1/task`,
    repoId: repo.id,
    path: '/repo1/task',
    head: 'original-head',
    hostId: LOCAL_EXECUTION_HOST_ID,
    instanceId: 'original'
  })
  const replacement = { ...original, instanceId: 'replacement', head: 'replacement-head' }
  useAppStore.setState({
    repos: [repo],
    activeWorktreeId: null,
    worktreesByRepo: { [repo.id]: [original] }
  })
  const refresh = () => {
    const copy = resolveWorktreeGitCopyNow(original.id, LOCAL_EXECUTION_HOST_ID)
    if (!copy) {
      throw new Error('Fixture worktree must resolve')
    }
    return refreshGitStatusForWorktree({
      target: copy.transport,
      ownerHostId: copy.hostId,
      worktreeId: original.id,
      worktreePath: original.path,
      connectionId: copy.connectionId,
      deps: { ...useAppStore.getState(), fetchUpstreamStatus: async () => null }
    })
  }
  const pending = refresh()
  await dispatched.promise
  useAppStore.setState({ worktreesByRepo: { [repo.id]: [] } })
  useAppStore.setState({ worktreesByRepo: { [repo.id]: [replacement] } })
  useAppStore
    .getState()
    .setGitStatus(original.id, statusWithPaths('replacement.ts'), LOCAL_EXECUTION_HOST_ID)
  pendingStatus.resolve({ ...statusWithPaths('stale.ts'), head: 'stale-head' })
  await pending
  expect(useAppStore.getState().gitStatusByWorktree[original.id]).toEqual([
    { path: 'replacement.ts', status: 'modified', area: 'unstaged' }
  ])
  expect(useAppStore.getState().gitStatusOwnerByWorktree[original.id]).toBe(LOCAL_EXECUTION_HOST_ID)
  expect(useAppStore.getState().worktreesByRepo[repo.id][0]?.head).toBe('replacement-head')
  request = Promise.resolve({ ...statusWithPaths('fresh.ts'), head: 'fresh-head' })
  await refresh()
  expect(useAppStore.getState().gitStatusByWorktree[original.id]).toEqual([
    { path: 'fresh.ts', status: 'modified', area: 'unstaged' }
  ])
  expect(useAppStore.getState().worktreesByRepo[repo.id][0]?.head).toBe('fresh-head')
})
