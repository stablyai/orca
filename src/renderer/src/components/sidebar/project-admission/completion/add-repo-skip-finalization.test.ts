import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  finalizeImportedRepoAfterSkip,
  type AddRepoSkipFinalizationState
} from './add-repo-skip-finalization'

const remoteRepo: Repo = {
  id: 'repo-remote',
  path: '/srv/app',
  displayName: 'app',
  badgeColor: '#888888',
  addedAt: 1,
  executionHostId: 'ssh:devbox'
}

function skipFinalizationState(): AddRepoSkipFinalizationState {
  return {
    repos: [remoteRepo],
    filterRepoIds: [],
    setFilterRepoIds: vi.fn(),
    visibleWorkspaceHostIds: ['local'],
    workspaceHostScope: 'all',
    setVisibleWorkspaceHostIds: vi.fn(),
    activeRepoId: null,
    showActiveOnly: false,
    setActiveRepo: vi.fn(),
    setShowActiveOnly: vi.fn()
  }
}

describe('finalizeImportedRepoAfterSkip', () => {
  it('adds the imported project host to the Hosts filter hiding it', () => {
    const state = skipFinalizationState()
    finalizeImportedRepoAfterSkip(state, 'repo-remote')
    expect(state.setVisibleWorkspaceHostIds).toHaveBeenCalledWith(['local', 'ssh:devbox'])
  })
})
