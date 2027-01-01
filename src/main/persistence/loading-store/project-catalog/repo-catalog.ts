import type { ProjectHostSetup, ProjectHostSetupUpdateArgs } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { REPO_CATALOG_DOMAINS } from '../../profile-save-domains'
import { applyProjectHostSetupCompatibilityState } from '../../tracking-repos/project-host-compatibility'
import { carryLocalTasksToSuccessorProjects } from '../../tracking-repos/local-task-project-changes'
import { ProjectHostSetupPersistenceOperations } from '../../tracking-repos/project-host-setup-update'
import { hydrateRepo } from '../../tracking-repos/repo-hydration'
import { RepoOrderPersistenceOperations } from '../../tracking-repos/repo-order-operations'
import { RepoUpdatePersistenceOperations } from '../../tracking-repos/repo-update-operations'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

/** The saved repo rows and the project host setups derived from them. */
export class RepoCatalog {
  private repoOrder: RepoOrderPersistenceOperations | null = null
  private repoUpdates: RepoUpdatePersistenceOperations | null = null
  private hostSetups: ProjectHostSetupPersistenceOperations | null = null

  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'state'>,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly gitUsernameCache: ReadonlyMap<string, string>
  ) {}

  addRepo(repo: Repo): void {
    this.order().addRepo(repo)
  }

  reorderRepos(...args: Parameters<RepoOrderPersistenceOperations['reorderRepos']>): boolean {
    return this.order().reorderRepos(...args)
  }

  reorderReposForHost(
    ...args: Parameters<RepoOrderPersistenceOperations['reorderReposForHost']>
  ): boolean {
    return this.order().reorderReposForHost(...args)
  }

  updateRepo(...args: Parameters<RepoUpdatePersistenceOperations['updateRepo']>): Repo | null {
    const { runtime } = this
    this.repoUpdates ??= new RepoUpdatePersistenceOperations({
      // Read each time: a load repair replaces the state, so a captured one goes stale.
      get state() {
        return runtime.state
      },
      bumpLocalWorktreeScanGeneration,
      syncProjectHostSetupCompatibilityState: () => this.syncProjectHostSetups(),
      scheduleSave: (options) =>
        this.scheduling.scheduleSave(REPO_CATALOG_DOMAINS, undefined, undefined, options),
      hydrateRepo: (repo) => this.hydrateRepo(repo)
    })
    return this.repoUpdates.updateRepo(...args)
  }

  updateRepoBackedProjectHostSetup(
    setup: ProjectHostSetup,
    repo: Repo,
    updates: ProjectHostSetupUpdateArgs['updates']
  ): { setup: ProjectHostSetup; repo: Repo } | null {
    return this.setups().updateRepoBackedProjectHostSetup(setup, repo, updates)
  }

  updateIndependentProjectHostSetup(
    setup: ProjectHostSetup,
    updates: ProjectHostSetupUpdateArgs['updates']
  ): ProjectHostSetup {
    return this.setups().updateIndependentProjectHostSetup(setup, updates)
  }

  syncProjectHostSetups(): void {
    const { state } = this.runtime
    const { projects, projectHostSetups } = state
    applyProjectHostSetupCompatibilityState(state, state.repos)
    const localTasks = carryLocalTasksToSuccessorProjects(
      state.localTasksByProject,
      { projects, projectHostSetups },
      state
    )
    if (localTasks !== state.localTasksByProject) {
      state.localTasksByProject = localTasks
      this.scheduling.scheduleSave(['localTasksByProject'])
    }
  }

  hydrateRepo(repo: Repo): Repo {
    return hydrateRepo(repo, this.gitUsernameCache)
  }

  private order(): RepoOrderPersistenceOperations {
    this.repoOrder ??= new RepoOrderPersistenceOperations({
      runtime: this.runtime,
      syncProjectHostSetupCompatibilityState: () => this.syncProjectHostSetups(),
      scheduleSave: () => this.scheduling.scheduleSave(REPO_CATALOG_DOMAINS)
    })
    return this.repoOrder
  }

  private setups(): ProjectHostSetupPersistenceOperations {
    this.hostSetups ??= new ProjectHostSetupPersistenceOperations({
      runtime: this.runtime,
      updateRepo: (target, updates) => this.updateRepo(target, updates),
      scheduleSave: () => this.scheduling.scheduleSave(['projectHostSetups'])
    })
    return this.hostSetups
  }
}
