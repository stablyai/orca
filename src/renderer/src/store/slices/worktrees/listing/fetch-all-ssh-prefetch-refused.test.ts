// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '../../..'

vi.mock('./direct-ssh-authority', () => ({
  getCurrentDirectSshAuthority: () => null
}))

describe('fetchAllWorktrees refused batched SSH prefetch', () => {
  const originalState = useAppStore.getState()

  afterEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState(originalState, true)
  })

  it('falls back to the per-repo read when the batch refuses a repo', async () => {
    const repo: Repo = {
      id: 'repo-refused',
      path: '/srv/repo',
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 0,
      kind: 'git',
      connectionId: 'box'
    }
    const rejected = {
      status: 'rejected' as const,
      repoId: repo.id,
      executionHostId: 'ssh:box' as const
    }
    const listKnown = vi.fn(async () => rejected)
    const listKnownBatch = vi.fn(async () => [rejected])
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

    expect(listKnownBatch).toHaveBeenCalledTimes(1)
    expect(listKnown).toHaveBeenCalledWith({ repoId: repo.id, executionHostId: 'ssh:box' })
  })
})
