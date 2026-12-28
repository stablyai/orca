import {
  LazyRuntimeNestedRepoImport,
  LazyRuntimeRepositoryCloneController,
  LazyRuntimeRepositoryForkBackfill,
  LazyRuntimeRepositoryRefQueries,
  LazyRuntimeRepositoryRegistrationController,
  LazyRuntimeRepositorySettingsController,
  LazyRuntimeRepositorySparsePresets,
  LazyRuntimeServerEnvironmentCommands
} from '../construction/lazy-runtime-host-controllers'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'
import { RuntimeProjectHostSetupController } from './runtime-project-host-setup-controller'

type RepositorySettingsDependencies = ConstructorParameters<
  typeof LazyRuntimeRepositorySettingsController
>[0]

export type RuntimeRepositoryCommandHost = {
  getStore: () => RuntimeStore | null
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
  countLiveTerminalsForRepo: (repo: Repo) => number
} & Pick<
  RepositorySettingsDependencies,
  | 'findRegisteredRepo'
  | 'forgetTerminalTopology'
  | 'stopProjectTerminals'
  | 'notifyWorktreesChanged'
>

/** The host's projects: adding, cloning, importing, setting up and removing their repositories. */
export class RuntimeRepositoryCommands {
  readonly hostSetups: RuntimeProjectHostSetupController
  readonly nestedImport: LazyRuntimeNestedRepoImport
  readonly registrations: LazyRuntimeRepositoryRegistrationController
  readonly clones: LazyRuntimeRepositoryCloneController
  readonly settings: LazyRuntimeRepositorySettingsController
  readonly sparsePresets: LazyRuntimeRepositorySparsePresets
  readonly refQueries: LazyRuntimeRepositoryRefQueries
  readonly serverEnvironment = new LazyRuntimeServerEnvironmentCommands()
  readonly forkBackfill: LazyRuntimeRepositoryForkBackfill

  constructor(host: RuntimeRepositoryCommandHost) {
    const { getStore, resolveRepo } = host
    const catalog = {
      getStore,
      invalidateResolvedWorktrees: host.invalidateResolvedWorktrees,
      invalidateWorktreeScan: host.invalidateWorktreeScan,
      notifyReposChanged: host.notifyReposChanged
    }
    this.hostSetups = new RuntimeProjectHostSetupController({
      ...catalog,
      listRepos: () => getStore()?.getRepos() ?? [],
      addRepo: ({ path, hostId, displayName }, kind) =>
        this.registrations.add(path, kind, hostId, displayName, { preserveExistingKind: true }),
      cloneRepo: ({ url, destination, hostId, folderName, displayName }) =>
        this.clones.clone(url, destination, hostId, folderName, displayName),
      resolveRepositoryMetadata: (repo) => this.forkBackfill.resolve(repo),
      proveOriginIsNotFork: (repo, projectId) =>
        this.forkBackfill.proveOriginIsNotFork(repo, projectId),
      enqueueRepositoryMetadata: (repos) => void this.forkBackfill.enqueue(repos),
      notifyWorktreesChanged: (repoId) =>
        host.notifyWorktreesChanged(repoId, { invalidateGitScans: false }),
      countLiveTerminalsForRepo: host.countLiveTerminalsForRepo
    })
    this.nestedImport = new LazyRuntimeNestedRepoImport(catalog)
    this.registrations = new LazyRuntimeRepositoryRegistrationController(catalog)
    this.clones = new LazyRuntimeRepositoryCloneController(catalog)
    this.settings = new LazyRuntimeRepositorySettingsController({
      ...catalog,
      resolveRepo,
      findRegisteredRepo: host.findRegisteredRepo,
      forgetTerminalTopology: host.forgetTerminalTopology,
      stopProjectTerminals: host.stopProjectTerminals,
      notifyWorktreesChanged: host.notifyWorktreesChanged
    })
    this.sparsePresets = new LazyRuntimeRepositorySparsePresets({ getStore, resolveRepo })
    this.refQueries = new LazyRuntimeRepositoryRefQueries({ resolveRepo })
    this.forkBackfill = new LazyRuntimeRepositoryForkBackfill(getStore, host.notifyReposChanged)
  }
}
