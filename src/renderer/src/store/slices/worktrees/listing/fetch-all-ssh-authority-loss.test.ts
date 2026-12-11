// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '../../..'

const authority = vi.hoisted(() => ({ calls: 0 }))

vi.mock('./direct-ssh-authority', () => ({
  // First read (prefetch partition) sees authority; every later read has lost it.
  getCurrentDirectSshAuthority: () => (authority.calls++ === 0 ? { connected: true } : null)
}))

describe('fetchAllWorktrees SSH authority lost mid-refresh', () => {
  const originalState = useAppStore.getState()

  afterEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState(originalState, true)
  })

  it('reads persisted metadata for a repo that was not in the batched prefetch', async () => {
    const repo: Repo = {
      id: 'repo-lost-authority',
      path: '/srv/repo',
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 0,
      kind: 'git',
      connectionId: 'box'
    }
    const listKnown = vi.fn(async () => ({
      status: 'rejected' as const,
      repoId: repo.id,
      executionHostId: 'ssh:box' as const
    }))
    const listKnownBatch = vi.fn(async () => [])
    vi.stubGlobal('window', {
      ...window,
      api: {
        ...window.api,
        worktrees: {
          ...window.api?.worktrees,
          listKnownForExecutionHost: listKnown,
          listKnownForExecutionHosts: listKnownBatch
        }
      }
    })
    useAppStore.setState({ repos: [repo] })

    await useAppStore.getState().fetchAllWorktrees()

    expect(listKnownBatch).not.toHaveBeenCalled()
    expect(listKnown).toHaveBeenCalledWith({ repoId: repo.id, executionHostId: 'ssh:box' })
  })
})
