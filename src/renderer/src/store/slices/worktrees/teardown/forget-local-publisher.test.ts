import { expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

it.each([
  ['ssh:t', 'b', 'runtime:b'],
  ['runtime:a', 'a', 'runtime:a']
] as const)(
  'forget-local preserves a replacement on %s published by %s',
  async (hostId, publisher, activeHost) => {
    const store = createTestStore()
    const id = 'repo::/feature'
    const original = makeWorktree({
      id,
      repoId: 'repo',
      hostId: 'ssh:t',
      runtimeOwnerEnvironmentId: 'a'
    })
    const replacement = { ...original, hostId, runtimeOwnerEnvironmentId: publisher }
    seedStore(store, { worktreesByRepo: { repo: [original] } })
    const forgetLocal = async () => {
      store.setState({
        worktreesByRepo: { repo: [replacement] },
        activeWorktreeId: id,
        activeWorkspaceExecutionHostId: activeHost,
        tabsByWorktree: { [id]: [makeTab({ id: 'tab-b', worktreeId: id })] }
      })
      return {}
    }
    vi.stubGlobal('window', {
      api: { worktrees: { forgetLocal }, ephemeralVm: { listRuntimes: async () => [] } }
    })
    try {
      const result = await store
        .getState()
        .removeWorktree({ id, executionHostId: 'ssh:t' }, false, { mode: 'forget-local' })
      expect(result.ok).toBe(true)
      const state = store.getState()
      expect(state.worktreesByRepo.repo).toEqual([replacement])
      expect(state.activeWorkspaceExecutionHostId).toBe(activeHost)
      expect(state.tabsByWorktree[id].map((tab) => tab.id)).toEqual(['tab-b'])
      expect(state.deleteStateByWorktreeId).toEqual({})
    } finally {
      vi.unstubAllGlobals()
    }
  }
)

it('settles a stopped PTY without clearing a new checkout using the same tab ID', async () => {
  const store = createTestStore()
  const id = 'repo::/feature'
  const original = makeWorktree({ id, repoId: 'repo', hostId: 'ssh:t', instanceId: 'old' })
  const replacement = { ...original, instanceId: 'new' }
  const tab = makeTab({ id: 'tab', worktreeId: id, ptyId: 'pty-old' })
  seedStore(store, {
    worktreesByRepo: { repo: [original] },
    tabsByWorktree: { [id]: [tab] },
    ptyIdsByTabId: { tab: ['pty-old'] },
    deleteManagedBrowserSessionProfile: async () => {}
  })
  vi.stubGlobal('window', {
    api: {
      worktrees: { forgetLocal: async () => ({}) },
      ephemeralVm: { listRuntimes: async () => [] },
      pty: {
        kill: async () => {
          store.setState({
            worktreesByRepo: { repo: [replacement] },
            tabsByWorktree: { [id]: [{ ...tab, ptyId: 'pty-new' }] },
            ptyIdsByTabId: { tab: ['pty-new'] }
          })
        }
      }
    }
  })
  try {
    const result = await store
      .getState()
      .removeWorktree({ id, executionHostId: 'ssh:t' }, false, { mode: 'forget-local' })
    expect(result.ok).toBe(true)
    const state = store.getState()
    expect(state.worktreesByRepo.repo).toEqual([replacement])
    expect(state.tabsByWorktree[id][0].ptyId).toBe('pty-new')
    expect(state.ptyIdsByTabId).toEqual({ tab: ['pty-new'] })
    expect(state.pendingPtyShutdownIds).toEqual({})
  } finally {
    vi.unstubAllGlobals()
  }
})
