import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getProjectIdentityKey } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

type MockStoreState = {
  repos: Repo[]
  pendingWorktreeCreations: Record<string, unknown>
  activePendingCreationId: string
  updatePendingWorktreeCreation: (...args: unknown[]) => unknown
}

const { prepareTarget, updatePending, state } = vi.hoisted(() => {
  const updatePending = vi.fn()
  const state: MockStoreState = {
    repos: [],
    pendingWorktreeCreations: {},
    activePendingCreationId: 'create-1',
    updatePendingWorktreeCreation: updatePending
  }
  return { prepareTarget: vi.fn(), updatePending, state }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/ephemeral-vm/ephemeral-vm-workspace-target', () => ({
  prepareEphemeralVmWorkspaceTarget: prepareTarget
}))

import { prepareRequestForCreate } from './ephemeral-vm-worktree-creation'

function request(projectId: string): WorktreeCreationRequest {
  return {
    repoId: 'repo-1',
    name: 'feature',
    setupDecision: 'skip',
    agent: null,
    pendingFirstAgentMessageRename: false,
    note: '',
    startupPlan: null,
    quickPrompt: '',
    quickTelemetry: null,
    ephemeralVmRecipe: { sourceRepoId: 'repo-1', recipeId: 'sandbox', projectId }
  }
}

describe('prepareRequestForCreate', () => {
  beforeEach(() => {
    prepareTarget
      .mockReset()
      .mockResolvedValue({ ok: false, error: 'provision failed', stderr: '' })
    updatePending.mockReset()
    state.repos = [
      {
        id: 'repo-1',
        path: '/src/app',
        displayName: 'app',
        badgeColor: '',
        addedAt: 1,
        gitRemoteIdentity: null
      }
    ]
    state.pendingWorktreeCreations = { 'create-1': {} }
    vi.stubGlobal('window', { api: { ephemeralVm: {} } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rejects a host-local project before provisioning a VM it could never register', async () => {
    await expect(prepareRequestForCreate('create-1', request('repo:repo-1'))).resolves.toBeNull()

    expect(prepareTarget).not.toHaveBeenCalled()
    expect(updatePending).toHaveBeenCalledWith('create-1', {
      status: 'error',
      error: expect.stringContaining('network Git remote')
    })
  })

  it('reports a pending remote check instead of asking for a remote', async () => {
    state.repos = state.repos.map((repo) => ({ ...repo, gitRemoteIdentity: undefined }))

    await expect(prepareRequestForCreate('create-1', request('repo:repo-1'))).resolves.toBeNull()

    expect(prepareTarget).not.toHaveBeenCalled()
    expect(updatePending).toHaveBeenCalledWith('create-1', {
      status: 'error',
      error: expect.stringContaining('still checking')
    })
  })

  it('provisions when the source repo now resolves to GitHub despite a stale repo: recipe id', async () => {
    const [sourceRepo] = state.repos.map((repo) => ({
      ...repo,
      gitRemoteIdentity: {
        canonicalKey: 'github.com/team/app',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/team/app.git'
      }
    }))
    state.repos = [sourceRepo]
    const githubProjectId = getProjectIdentityKey(sourceRepo)
    expect(githubProjectId).toMatch(/^github:/)

    await prepareRequestForCreate('create-1', request('repo:repo-1'))

    expect(prepareTarget).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: githubProjectId })
    )
  })

  it('provisions for a project keyed by a portable Git remote', async () => {
    await prepareRequestForCreate('create-1', request('git:example.com/team/app'))

    expect(prepareTarget).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'git:example.com/team/app' })
    )
  })
})
