import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { ProjectHostSetupPersistenceOperations } from './project-host-setup-update'

const repo: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#146c54',
  addedAt: 1000
}

const setup: ProjectHostSetup = {
  id: 'setup-1',
  projectId: 'project-1',
  hostId: 'local',
  repoId: repo.id,
  path: repo.path,
  displayName: repo.displayName,
  setupState: 'ready',
  setupMethod: 'legacy-repo',
  createdAt: 1000,
  updatedAt: 1000
}

describe('updateRepoBackedProjectHostSetup', () => {
  it.each(['octocat', ''])('rejects git username %j without writing the repo', (gitUsername) => {
    const updateRepo = vi.fn((target: Repo) => target)
    const operations = new ProjectHostSetupPersistenceOperations({
      state: getDefaultPersistedState('/home/me'),
      updateRepo,
      scheduleSave: () => {}
    })

    expect(() =>
      operations.updateRepoBackedProjectHostSetup(setup, repo, {
        displayName: 'renamed',
        gitUsername
      })
    ).toThrow('Repo-backed project host setups take their git username from git config.')
    expect(updateRepo).not.toHaveBeenCalled()
  })
})
