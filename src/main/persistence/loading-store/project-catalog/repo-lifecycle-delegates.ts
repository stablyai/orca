import type {
  ProjectHostSetup,
  ProjectHostSetupUpdateArgs
} from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { REPO_CATALOG_DOMAINS } from '../../profile-save-domains'
import { preserveUpgradedFolderProjects } from '../../tracking-repos/upgraded-folder-projects'
import { applyProjectHostSetupCompatibilityState } from '../../tracking-repos/project-host-compatibility'
import { ProjectHostSetupPersistenceOperations } from '../../tracking-repos/project-host-setup-update'
import { hydrateRepo as hydrateRepoOperation } from '../../tracking-repos/repo-hydration'
import { RepoOrderPersistenceOperations } from '../../tracking-repos/repo-order-operations'
import { RepoUpdatePersistenceOperations } from '../../tracking-repos/repo-update-operations'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import type { StoreRuntimeState } from '../store-runtime-state'
import { scheduleSave, type WriteSchedulingOperations } from '../profile-writing/write-scheduling'

export type RepoLifecycleOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'gitUsernameCache'
  | 'heldLayouts'
  | 'loadProvedReposUnmoved'
  | 'projectHostSetupOperations'
  | 'repoOrderOperations'
  | 'repoUpdateOperations'
  | 'state'
  | 'orcadTerminalRestoreHints'
  | 'settingsChangeListeners'
>

export const repoLifecycleOperationsContext = Symbol('RepoLifecycleOperations')

export type RepoLifecycleOperationsContext = {
  runtime: RepoLifecycleOperationsRuntime
  scheduling: WriteSchedulingOperations
}

export type RepoLifecycleOwner = {
  readonly [repoLifecycleOperationsContext]: RepoLifecycleOperationsContext
  updateRepo(
    target: Parameters<RepoUpdatePersistenceOperations['updateRepo']>[0],
    updates: Parameters<RepoUpdatePersistenceOperations['updateRepo']>[1]
  ): Repo | null
}

export function getRepoOrderOperations(owner: RepoLifecycleOwner): RepoOrderPersistenceOperations {
  owner[repoLifecycleOperationsContext].runtime.repoOrderOperations ??=
    new RepoOrderPersistenceOperations({
      state: owner[repoLifecycleOperationsContext].runtime.state,
      syncProjectHostSetupCompatibilityState: () => syncProjectHostSetupCompatibilityState(owner),
      scheduleSave: () =>
        scheduleSave(owner[repoLifecycleOperationsContext].scheduling, REPO_CATALOG_DOMAINS)
    })
  return owner[repoLifecycleOperationsContext].runtime.repoOrderOperations
}

export function getRepoUpdateOperations(
  owner: RepoLifecycleOwner
): RepoUpdatePersistenceOperations {
  owner[repoLifecycleOperationsContext].runtime.repoUpdateOperations ??=
    new RepoUpdatePersistenceOperations({
      state: owner[repoLifecycleOperationsContext].runtime.state,
      bumpLocalWorktreeScanGeneration,
      syncProjectHostSetupCompatibilityState: () => syncProjectHostSetupCompatibilityState(owner),
      scheduleSave: (options) =>
        scheduleSave(
          owner[repoLifecycleOperationsContext].scheduling,
          REPO_CATALOG_DOMAINS,
          undefined,
          undefined,
          options
        ),
      hydrateRepo: (repo) => hydrateRepo(owner, repo)
    })
  return owner[repoLifecycleOperationsContext].runtime.repoUpdateOperations
}

export function syncProjectHostSetupCompatibilityState(owner: RepoLifecycleOwner): void {
  const state = owner[repoLifecycleOperationsContext].runtime.state
  preserveUpgradedFolderProjects(state, state.repos)
  applyProjectHostSetupCompatibilityState(state, state.repos)
}

export function getProjectHostSetupOperations(
  owner: RepoLifecycleOwner
): ProjectHostSetupPersistenceOperations {
  owner[repoLifecycleOperationsContext].runtime.projectHostSetupOperations ??=
    new ProjectHostSetupPersistenceOperations({
      state: owner[repoLifecycleOperationsContext].runtime.state,
      updateRepo: (target, updates) => owner.updateRepo(target, updates),
      scheduleSave: () =>
        scheduleSave(owner[repoLifecycleOperationsContext].scheduling, ['projectHostSetups'])
    })
  return owner[repoLifecycleOperationsContext].runtime.projectHostSetupOperations
}

export function updateRepoBackedProjectHostSetup(
  owner: RepoLifecycleOwner,
  setup: ProjectHostSetup,
  repo: Repo,
  updates: ProjectHostSetupUpdateArgs['updates']
): { setup: ProjectHostSetup; repo: Repo } | null {
  return getProjectHostSetupOperations(owner).updateRepoBackedProjectHostSetup(setup, repo, updates)
}

export function updateIndependentProjectHostSetup(
  owner: RepoLifecycleOwner,
  setup: ProjectHostSetup,
  updates: ProjectHostSetupUpdateArgs['updates']
): ProjectHostSetup {
  return getProjectHostSetupOperations(owner).updateIndependentProjectHostSetup(setup, updates)
}

export function hydrateRepo(owner: RepoLifecycleOwner, repo: Repo): Repo {
  return hydrateRepoOperation(repo, owner[repoLifecycleOperationsContext].runtime.gitUsernameCache)
}
