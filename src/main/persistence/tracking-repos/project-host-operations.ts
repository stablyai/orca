import { forgottenPathUpdate } from './forgotten-path-update'
import type { ProjectRemovalCaller } from './project-removal-caller'
import type { ProfileSaveDomains } from '../profile-save-domains'
import type {
  Project,
  ProjectCreateArgs,
  ProjectHostSetup,
  ProjectHostSetupCreateArgs,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteArgs,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult,
  ProjectUpdateArgs
} from '../../../shared/project/project-types'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  createRepoRowExecutionHostLookup,
  type RepoRowExecutionHostLookup
} from '../../../shared/execution-host/worktree-execution-host-resolution'
import { findProjectHostSetup } from '../../../shared/project/host-setup/project-host-setup-target'
import { makeProjectHostSetupId } from './project-host-compatibility'
import {
  applyProjectRecordUpdates,
  buildStandaloneProjectRecord,
  removeStandaloneProjectRecord
} from './project-record-mutations'
import { repoGitUsernameCacheKey } from './repo-hydration'
import { dropLocalTasksOfProjects } from './local-task-project-changes'

export type ProjectHostMutationOperations = {
  state: PersistedState
  gitUsernameCache: Map<string, string>
  bumpLocalWorktreeScanGeneration: (repoId: string) => void
  hydrateRepo: (repo: Repo) => Repo
  updateRepoBackedProjectHostSetup: (
    setup: ProjectHostSetup,
    repo: Repo,
    updates: ProjectHostSetupUpdateArgs['updates']
  ) => { setup: ProjectHostSetup; repo: Repo } | null
  updateIndependentProjectHostSetup: (
    setup: ProjectHostSetup,
    updates: ProjectHostSetupUpdateArgs['updates']
  ) => ProjectHostSetup
  removeProjectForHost: (target: RepoHostTarget, caller?: ProjectRemovalCaller) => void
  scheduleSave: (
    domains: ProfileSaveDomains,
    options?: { preservesRoutingCatalog?: boolean }
  ) => void
}

export class ProjectHostPersistenceOperations {
  /** Repo rows by id, for keyed reads; dropped by every `repos` write and rebuilt on next use. */
  private repoIndex: { source: Repo[]; lookup: RepoRowExecutionHostLookup<Repo> } | null = null
  /** Hydrated rows, dropped with the index; reads at sidebar polling rates must not re-sanitize every repo. */
  private hydratedRows = new WeakMap<Repo, Repo>()
  private hydratedList: { source: Repo[]; rows: Repo[] } | null = null

  constructor(private readonly operations: ProjectHostMutationOperations) {}

  /** A write changed the repo collection or any row's fields; every row edit must save `repos`. */
  invalidateRepoIndex(): void {
    this.repoIndex = null
    this.hydratedRows = new WeakMap()
    this.hydratedList = null
  }

  /** The repo registered under `id` on `hostId`, by key: never a pass over every registration. */
  getRepoForHost(id: string, hostId: ExecutionHostId): Repo | undefined {
    const repo = this.repoLookup().byHost(id, hostId)
    return repo ? this.readHydratedRepo(repo) : undefined
  }

  updateLocalForgottenPaths(
    paths: ReadonlyMap<string, readonly string[]>,
    action: 'forget' | 'release'
  ): boolean {
    const lookup = this.repoLookup()
    const changes: {
      repo: Repo
      update: Pick<Repo, 'forgottenWorktreePaths' | 'importedExternalWorktreePaths'>
    }[] = []
    for (const [id, checkouts] of paths) {
      const repo = lookup.byHost(id, LOCAL_EXECUTION_HOST_ID)
      if (!repo) {
        continue
      }
      const update = forgottenPathUpdate(repo, checkouts, action)
      if (update) {
        changes.push({ repo, update })
      }
    }
    if (!changes.length) {
      return false
    }
    // Visibility paths do not feed project or host setup projection.
    for (const { repo, update } of changes) {
      Object.assign(repo, update)
      this.operations.bumpLocalWorktreeScanGeneration(repo.id)
    }
    this.operations.scheduleSave(['repos'], { preservesRoutingCatalog: true })
    return true
  }

  private repoLookup(): RepoRowExecutionHostLookup<Repo> {
    // A replaced collection is a new array, even with no write notice.
    if (this.repoIndex?.source !== this.state.repos) {
      this.repoIndex = {
        source: this.state.repos,
        lookup: createRepoRowExecutionHostLookup(this.state.repos)
      }
    }
    return this.repoIndex.lookup
  }

  private readHydratedRepo(repo: Repo): Repo {
    let hydrated = this.hydratedRows.get(repo)
    if (!hydrated) {
      hydrated = this.hydrateRepo(repo)
      this.hydratedRows.set(repo, hydrated)
    }
    return hydrated
  }

  private get state(): PersistedState {
    return this.operations.state
  }

  private get gitUsernameCache(): Map<string, string> {
    return this.operations.gitUsernameCache
  }

  private hydrateRepo(repo: Repo): Repo {
    return this.operations.hydrateRepo(repo)
  }

  private scheduleSave(domains: ProfileSaveDomains): void {
    this.operations.scheduleSave(domains)
  }

  getRepos(): Repo[] {
    // A replaced collection is a new array, even with no write notice.
    if (this.hydratedList?.source !== this.state.repos) {
      this.hydratedList = {
        source: this.state.repos,
        rows: this.state.repos.map((repo) => this.readHydratedRepo(repo))
      }
    }
    return [...this.hydratedList.rows]
  }

  getProjects(): Project[] {
    return [...this.state.projects]
  }

  createProject(args: ProjectCreateArgs): Project {
    const project = buildStandaloneProjectRecord(this.state.projects, args)
    this.state.projects.push(project)
    this.scheduleSave(['projects'])
    return { ...project }
  }

  deleteStandaloneProject(target: { projectId: string }): Project | null {
    const removed = removeStandaloneProjectRecord(this.state, target.projectId)
    if (!removed) {
      return null
    }
    this.scheduleSave(removed.removedSetups ? ['projects', 'projectHostSetups'] : ['projects'])
    const localTasks = dropLocalTasksOfProjects(this.state.localTasksByProject, [target.projectId])
    if (localTasks !== this.state.localTasksByProject) {
      this.state.localTasksByProject = localTasks
      this.scheduleSave(['localTasksByProject'])
    }
    return removed.project
  }

  updateProject(id: string, updates: ProjectUpdateArgs['updates']): Project | null {
    const project = this.state.projects.find((entry) => entry.id === id)
    if (!project) {
      return null
    }
    applyProjectRecordUpdates(project, updates, (repoId) =>
      this.operations.bumpLocalWorktreeScanGeneration(repoId)
    )
    this.scheduleSave(['projects'])
    return { ...project }
  }

  getProjectHostSetups(): ProjectHostSetup[] {
    return [...this.state.projectHostSetups]
  }

  createProjectHostSetup(args: ProjectHostSetupCreateArgs): ProjectHostSetupCreateResult | null {
    const project = this.state.projects.find((entry) => entry.id === args.projectId)
    if (!project) {
      return null
    }
    const hostId = normalizeExecutionHostId(args.hostId)
    if (!hostId) {
      throw new Error(`Invalid host ID: ${args.hostId}`)
    }
    const memberId = args.memberId?.trim() || undefined
    const duplicateSetup = this.state.projectHostSetups.find(
      (entry) =>
        entry.projectId === project.id &&
        entry.hostId === hostId &&
        (entry.memberId ?? undefined) === memberId
    )
    if (duplicateSetup) {
      throw new Error(`Project host setup already exists: ${duplicateSetup.id}`)
    }
    const now = Date.now()
    const existingIds = new Set(this.state.projectHostSetups.map((entry) => entry.id))
    const setup: ProjectHostSetup = {
      id: makeProjectHostSetupId(project.id, hostId, existingIds, args.setupId),
      projectId: project.id,
      ...(memberId ? { memberId } : {}),
      hostId,
      repoId: '',
      path: args.path?.trim() ?? '',
      displayName: args.displayName?.trim() || project.displayName,
      ...(args.kind ? { kind: args.kind } : {}),
      ...(args.worktreeBasePath?.trim() ? { worktreeBasePath: args.worktreeBasePath.trim() } : {}),
      ...(args.gitUsername?.trim() ? { gitUsername: args.gitUsername.trim() } : {}),
      setupState: args.setupState ?? 'not-set-up',
      setupMethod: args.setupMethod ?? 'provisioned',
      createdAt: now,
      updatedAt: now
    }
    // Independent setup persistence survives future repo projection sync.
    this.state.projectHostSetups.push(setup)
    this.scheduleSave(['projectHostSetups'])
    return { project, setup }
  }

  updateProjectHostSetup(args: ProjectHostSetupUpdateArgs): ProjectHostSetupUpdateResult | null {
    const setup = findProjectHostSetup(this.state.projectHostSetups, args)
    if (!setup) {
      return null
    }
    const project = this.state.projects.find((entry) => entry.id === setup.projectId)
    if (!project) {
      return null
    }
    const repo = this.findSetupRepo(setup)
    if (setup.repoId && !repo) {
      // A stale repo-backed setup; editing it would write a sibling host's row.
      return null
    }
    if (repo) {
      const updated = this.operations.updateRepoBackedProjectHostSetup(setup, repo, args.updates)
      const updatedProject = updated
        ? this.state.projects.find((entry) => entry.id === updated.setup.projectId)
        : undefined
      return updated && updatedProject
        ? { project: updatedProject, setup: updated.setup, repo: updated.repo }
        : null
    }
    const updatedSetup = this.operations.updateIndependentProjectHostSetup(setup, args.updates)
    return { project, setup: updatedSetup }
  }

  // Same-ID repos require host proof; sibling-host fallback would edit the wrong row.
  private findSetupRepo(setup: ProjectHostSetup): Repo | undefined {
    return setup.repoId
      ? this.state.repos.find(
          (entry) => entry.id === setup.repoId && getRepoExecutionHostId(entry) === setup.hostId
        )
      : undefined
  }

  deleteProjectHostSetup(
    args: ProjectHostSetupDeleteArgs,
    caller?: ProjectRemovalCaller
  ): ProjectHostSetupDeleteResult | null {
    const setup = findProjectHostSetup(this.state.projectHostSetups, args)
    if (!setup) {
      return null
    }
    const project = this.state.projects.find((entry) => entry.id === setup.projectId)
    if (!project) {
      return null
    }
    const repo = this.findSetupRepo(setup)
    if (repo) {
      this.operations.removeProjectForHost(repo, caller)
      return { project, setup, repo: this.hydrateRepo(repo) }
    }
    this.state.projectHostSetups = this.state.projectHostSetups.filter((entry) => entry !== setup)
    this.scheduleSave(['projectHostSetups'])
    return { project, setup }
  }

  getRepoCount(): number {
    return this.state.repos.length
  }

  /** Every registration under `id`, by key: never a pass over every registration. */
  getRepoRegistrations(id: string): readonly RepoHostTarget[] {
    return this.repoLookup().rowsFor(id)
  }

  /** The first registration under `id`, by key. */
  getRepo(id: string): Repo | undefined {
    const repo = this.repoLookup().rowsFor(id)[0]
    return repo ? this.readHydratedRepo(repo) : undefined
  }

  /** Store probed usernames by exact repo/host; renderer patches cannot author this cache. Returns whether hydration changed. */
  setResolvedRepoGitUsername(
    target: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
    username: string
  ): boolean {
    const targetHostId = getRepoExecutionHostId(target)
    const repo = this.state.repos.find(
      (r) => r.id === target.id && getRepoExecutionHostId(r) === targetHostId
    )
    if (!repo) {
      return false
    }
    const cacheKey = repoGitUsernameCacheKey(repo)
    const previous = this.gitUsernameCache.get(cacheKey) ?? repo.gitUsername ?? ''
    this.gitUsernameCache.set(cacheKey, username)
    if (previous === username) {
      return false
    }
    if (username) {
      // Retain branch-prefix identity for startup before background enrichment reruns.
      repo.gitUsername = username
    } else {
      delete repo.gitUsername
    }
    this.scheduleSave(['repos'])
    return true
  }
}
