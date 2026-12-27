import {
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from '../../../shared/project/host-setup/project-host-setup-projection'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type {
  ProjectHostSetup,
  ProjectHostSetupUpdateArgs
} from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoUpdatePersistenceOperations } from './repo-update-operations'

export type ProjectHostSetupUpdateOperations = {
  state: PersistedState
  updateRepo: RepoUpdatePersistenceOperations['updateRepo']
  scheduleSave: () => void
}

export class ProjectHostSetupPersistenceOperations {
  constructor(private readonly operations: ProjectHostSetupUpdateOperations) {}

  private get state(): PersistedState {
    return this.operations.state
  }

  private updateRepo(
    ...args: Parameters<RepoUpdatePersistenceOperations['updateRepo']>
  ): ReturnType<RepoUpdatePersistenceOperations['updateRepo']> {
    return this.operations.updateRepo(...args)
  }

  private scheduleSave(): void {
    this.operations.scheduleSave()
  }

  updateRepoBackedProjectHostSetup(
    setup: ProjectHostSetup,
    repo: Repo,
    updates: ProjectHostSetupUpdateArgs['updates']
  ): { setup: ProjectHostSetup; repo: Repo } | null {
    if (updates.path !== undefined && updates.path !== repo.path) {
      throw new Error(
        'Repo-backed project host setup paths must be changed by re-importing the project.'
      )
    }
    if (updates.setupState !== undefined && updates.setupState !== 'ready') {
      throw new Error('Repo-backed project host setups cannot be marked unavailable.')
    }
    if (updates.gitUsername !== undefined) {
      throw new Error('Repo-backed project host setups take their git username from git config.')
    }
    const repoUpdates: Parameters<RepoUpdatePersistenceOperations['updateRepo']>[1] = {}
    const pin = updates.pinFolderProjectId
    if (pin !== undefined) {
      if (
        !isRepoKeyedProjectId(pin) ||
        setup.projectId !== pin ||
        getProjectIdentityKey(repo) !== pin ||
        repo.kind !== 'folder' ||
        setup.setupState !== 'ready' ||
        updates.path !== repo.path
      ) {
        throw new Error('The source folder changed. Select the project again.')
      }
      repoUpdates.linkedFolderProjectId = pin
    }
    if (updates.displayName !== undefined) {
      repoUpdates.displayName = updates.displayName
    }
    if (updates.worktreeBasePath !== undefined) {
      repoUpdates.worktreeBasePath = updates.worktreeBasePath
    }
    if (updates.kind !== undefined) {
      repoUpdates.kind = updates.kind
    }
    if (updates.kind === 'folder') {
      repoUpdates.keepFolderKind = true
    }
    if (updates.setupMethod === 'provisioned') {
      throw new Error('Repo-backed project host setups cannot be marked provisioned.')
    }
    if (updates.setupMethod !== undefined && updates.setupMethod !== 'legacy-repo') {
      repoUpdates.projectHostSetupMethod = updates.setupMethod
    }
    const updatedRepo =
      Object.keys(repoUpdates).length > 0 ? this.updateRepo(repo, repoUpdates) : repo
    if (!updatedRepo) {
      return null
    }
    return {
      setup:
        this.state.projectHostSetups.find(
          (entry) => entry.id === setup.id && entry.hostId === setup.hostId
        ) ?? setup,
      repo: updatedRepo
    }
  }

  updateIndependentProjectHostSetup(
    setup: ProjectHostSetup,
    updates: ProjectHostSetupUpdateArgs['updates']
  ): ProjectHostSetup {
    if (updates.pinFolderProjectId !== undefined) {
      throw new Error('Only a registered folder can be linked to another host.')
    }
    if (updates.displayName !== undefined) {
      setup.displayName = updates.displayName.trim() || setup.displayName
    }
    if (updates.path !== undefined) {
      setup.path = updates.path.trim() || setup.path
    }
    if (updates.worktreeBasePath !== undefined) {
      const worktreeBasePath = updates.worktreeBasePath.trim()
      if (worktreeBasePath) {
        setup.worktreeBasePath = worktreeBasePath
      } else {
        delete setup.worktreeBasePath
      }
    }
    if (updates.kind !== undefined) {
      setup.kind = updates.kind
    }
    if (updates.gitUsername !== undefined) {
      const gitUsername = updates.gitUsername.trim()
      if (gitUsername) {
        setup.gitUsername = gitUsername
      } else {
        delete setup.gitUsername
      }
    }
    if (updates.setupState !== undefined) {
      setup.setupState = updates.setupState
    }
    if (updates.setupMethod !== undefined) {
      setup.setupMethod = updates.setupMethod
    }
    setup.updatedAt = Date.now()
    this.scheduleSave()
    return setup
  }
}
