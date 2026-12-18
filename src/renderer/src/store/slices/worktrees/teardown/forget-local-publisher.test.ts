import { expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

it('forgetting a paired checkout preserves a new publisher of the same SSH target', async () => {
  const store = createTestStore()
  const id = 'repo::/feature'
  const original = makeWorktree({
    id,
    repoId: 'repo',
    hostId: 'ssh:t',
    runtimeOwnerEnvironmentId: 'a'
  })
  seedStore(store, { worktreesByRepo: { repo: [original] } })
  const forgetLocal = async () => {
    store.setState({
      worktreesByRepo: { repo: [{ ...original, runtimeOwnerEnvironmentId: 'b' }] },
      activeWorktreeId: id,
      activeWorkspaceExecutionHostId: 'runtime:b',
      tabsByWorktree: { [id]: [makeTab({ id: 'tab-b', worktreeId: id })] }
    })
    return {}
  }
  vi.stubGlobal('window', { api: { worktrees: { forgetLocal } } })
  try {
    const result = await store
      .getState()
      .removeWorktree({ id, executionHostId: 'ssh:t' }, false, { mode: 'forget-local' })
    expect(result.ok).toBe(true)
    const state = store.getState()
    expect(state.worktreesByRepo.repo.map((row) => row.runtimeOwnerEnvironmentId)).toEqual(['b'])
    expect(state.activeWorkspaceExecutionHostId).toBe('runtime:b')
    expect(state.tabsByWorktree[id].map((tab) => tab.id)).toEqual(['tab-b'])
    expect(state.deleteStateByWorktreeId).toEqual({})
  } finally {
    vi.unstubAllGlobals()
  }
})
