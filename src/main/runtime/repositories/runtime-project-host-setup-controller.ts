import type { ProjectRemovalCaller } from '../../persistence/tracking-repos/project-removal-caller'
import type {
  Project,
  ProjectHostSetup,
  ProjectHostSetupCloneArgs,
  ProjectHostSetupCreateArgs,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteArgs,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupExistingFolderArgs,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult,
  ProjectUpdateArgs
} from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getProjectHostSetupForRepo } from '../../../shared/project/host-setup/project-host-setup-lookup'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'
import {
  holdProjectRow,
  keepProjectRow,
  releaseProjectRow,
  runProjectAdd,
  type ProjectAdd
} from '../../persistence/tracking-repos/project-add-claims'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { runWorktreeChangeInvalidators } from '../../workspaces/catalog/worktree-change-invalidators'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { readAllWorktreeMetaForRepo } from '../../persistence/host-qualified-worktree-meta'
import {
  countRepoWorkspacesWithMetadata,
  describeProjectRemovalRefusal
} from '../workspaces/removal/project-removal-impact'
import {
  assertWslMoveHostSetupIdWritable,
  assertWslMoveHostSetupWritable,
  assertWslMoveReposWritable
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { runtimeVisibleProjectHostSetups } from '../workspaces/catalog/runtime-visible-catalog'
import { assertNoProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import { releaseWorktreeCreatePreparationsForRepo } from '../../workspaces/creation/preparation/worktree-create-preparation-project-removal'
import {
  findProjectHostSetup,
  SERVER_SSH_PROJECT_ADD_UNAVAILABLE_MESSAGE,
  type ProjectHostSetupTarget
} from '../../../shared/project/host-setup/project-host-setup-target'
import { reposReadByOtherGit } from '../../workspaces/execution-host/project-runtime-change'
import { trackProjectMembersUpdate } from '../../telemetry/multi-repo-project-telemetry'

type RuntimeProjectHostSetupDependencies = RepositoryMetadataOwner & {
  getStore: () => RuntimeStore | null
  listRepos: () => Repo[]
  addRepo: (
    args: ProjectHostSetupExistingFolderArgs,
    kind: 'folder' | 'git'
  ) => Promise<{ repo: Repo; created: boolean }>
  cloneRepo: (args: ProjectHostSetupCloneArgs) => Promise<Repo>
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
  notifyWorktreesChanged: (repoId: string) => void
  countLiveTerminalsForRepo: (repo: Repo) => number
}

// cloneRepo runs locally; accepting SSH would register the client's checkout as a remote repo.
function assertCloneHostIsSupported(hostId: ExecutionHostId | null | undefined): void {
  if (parseExecutionHostId(hostId)?.kind !== 'ssh') {
    return
  }
  throw new Error(
    'Cloning onto an SSH host is not supported. Clone the repository on the host, then set the project up from that existing folder.'
  )
}

function sshTargetNotServedError(connectionId: string): SshHostNotServedError {
  return new SshHostNotServedError(connectionId, SERVER_SSH_PROJECT_ADD_UNAVAILABLE_MESSAGE)
}

export class RuntimeProjectHostSetupController {
  constructor(private readonly deps: RuntimeProjectHostSetupDependencies) {}

  listProjects(): Project[] {
    return this.deps.getStore()?.getProjects() ?? []
  }

  updateProject(projectId: string, updates: ProjectUpdateArgs['updates']): Project {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const existing = store.getProjects().find((entry) => entry.id === projectId)
    assertWslMoveReposWritable(store, existing?.sourceRepoIds ?? [])
    const finishMembersTelemetry = trackProjectMembersUpdate(existing)
    const runtimeBefore = existing?.localWindowsRuntimePreference
    const project = store.updateProject(projectId, updates)
    if (!project) {
      throw new Error(`Project not found: ${projectId}`)
    }
    finishMembersTelemetry(project)
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    for (const repoId of reposReadByOtherGit(runtimeBefore, project)) {
      this.deps.notifyWorktreesChanged(repoId)
    }
    return project
  }

  listSetups(): ProjectHostSetup[] {
    return this.deps.getStore()?.getProjectHostSetups() ?? []
  }

  /** What clients may list; internal lookups keep the full store, as `listSetups` does. */
  listVisibleSetups(): ProjectHostSetup[] {
    return runtimeVisibleProjectHostSetups(this.deps.getStore())
  }

  createSetup(args: ProjectHostSetupCreateArgs): ProjectHostSetupCreateResult {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    assertWslMoveHostSetupWritable(store, args)
    const result = store.createProjectHostSetup(args)
    if (!result) {
      throw new Error(`Project not found: ${args.projectId}`)
    }
    this.deps.notifyReposChanged()
    return result
  }

  setupExistingFolder(args: ProjectHostSetupExistingFolderArgs): Promise<ProjectHostSetupResult> {
    return runProjectAdd((setup) => this.setUpFolder(args, setup))
  }

  private async setUpFolder(
    args: ProjectHostSetupExistingFolderArgs,
    setup: ProjectAdd
  ): Promise<ProjectHostSetupResult> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const kind = args.kind === 'folder' ? 'folder' : 'git'
    const sshTargetId = getSshTargetIdForExecutionHost(args.hostId)
    if (sshTargetId) {
      throw sshTargetNotServedError(sshTargetId)
    }
    const { repo: added, created: repoWasCreated } = await this.deps.addRepo(args, kind)
    const repo = holdProjectRow(store, added, repoWasCreated, setup)
    // Stored remotes may predate user-added ones; probe current Git state.
    const folderRemote =
      repoWasCreated && repo.gitRemoteIdentity !== undefined
        ? repo
        : await (
            await import('../../workspaces/catalog/repo-git-remote-identity')
          ).readCurrentGitRemoteIdentity(repo)
    const result = await this.completeSetup(args, repo, folderRemote, setup)
    // Only now: a failed link deletes the new row without a removal tombstone.
    if (repoWasCreated) {
      void this.restoreOrphanedChats(result.repo)
    }
    return result
  }

  /** Moves a removed copy's saved chats onto a project whose whole add flow has committed. */
  async restoreOrphanedChats(repo: Repo): Promise<void> {
    const store = this.deps.getStore()
    if (store) {
      const { restoreOrphanedChats } = await import('./orphaned-chat-restore')
      await restoreOrphanedChats(store, repo)
    }
  }

  /** Keep repo.addRemote registered for older clients, but refuse unserved SSH targets with guidance for adding them on the right host. */
  addSshRepo(args: { connectionId: string }): Promise<Repo> {
    if (!this.deps.getStore()) {
      throw new Error('runtime_unavailable')
    }
    throw new SshHostNotServedError(args.connectionId, SERVER_SSH_PROJECT_ADD_UNAVAILABLE_MESSAGE)
  }

  setupClone(args: ProjectHostSetupCloneArgs): Promise<ProjectHostSetupResult> {
    return runProjectAdd((setup) => this.setUpClone(args, setup))
  }

  private async setUpClone(
    args: ProjectHostSetupCloneArgs,
    setup: ProjectAdd
  ): Promise<ProjectHostSetupResult> {
    assertCloneHostIsSupported(args.hostId)
    const knownRepoIds = new Set(this.deps.listRepos().map((repo) => repo.id))
    const store = this.deps.getStore()
    const cloned = await this.deps.cloneRepo(args)
    const repo = store ? holdProjectRow(store, cloned, !knownRepoIds.has(cloned.id), setup) : cloned
    return this.completeSetup(
      { ...args, path: repo.path, kind: 'git', setupMethod: 'cloned' },
      repo,
      // Fresh-clone remote is unprobed; Git-remote linking needs that fact.
      repo.gitRemoteIdentity === undefined
        ? await (
            await import('../../workspaces/catalog/repo-git-remote-identity')
          ).readCurrentGitRemoteIdentity(repo)
        : repo,
      setup
    )
  }

  // Refuse unavailable/WSL-moving projects before any Git probe.
  updateSetup(args: ProjectHostSetupUpdateArgs): Promise<ProjectHostSetupUpdateResult> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    assertWslMoveHostSetupIdWritable(store, args)
    return this.finishSetupUpdate(store, args)
  }

  private async finishSetupUpdate(
    store: RuntimeStore,
    args: ProjectHostSetupUpdateArgs
  ): Promise<ProjectHostSetupUpdateResult> {
    const { updateProjectHostSetupWithProvenKind } =
      await import('../../workspaces/catalog/folder-repo-git-conversion')
    const result = await updateProjectHostSetupWithProvenKind(
      store,
      (setupArgs) => {
        assertWslMoveHostSetupIdWritable(store, setupArgs)
        return store.updateProjectHostSetup(setupArgs)
      },
      args,
      true
    )
    if (!result) {
      throw new Error(`Project host setup not found: ${args.setupId}`)
    }
    if ('worktreeBasePath' in args.updates && result.repo) {
      const { prepareLocalWorktreeRootForRepo } =
        await import('../../workspaces/creation/worktree-root-preparation')
      void prepareLocalWorktreeRootForRepo(store, result.repo)
      invalidateAuthorizedRootsCache()
    }
    if (result.repo && ('path' in args.updates || 'kind' in args.updates)) {
      this.retireRepoCatalog(result.repo.id)
    }
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    return result
  }

  deleteSetup(
    args: ProjectHostSetupDeleteArgs,
    caller?: ProjectRemovalCaller
  ): ProjectHostSetupDeleteResult {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    assertWslMoveHostSetupIdWritable(store, args)
    const repo = this.findSetupRepo(args)
    if (repo) {
      assertNoProjectWorktreeCreate(repo)
      if (args.force === false) {
        this.assertSetupRemovalIsUnused(store, repo)
      }
      releaseWorktreeCreatePreparationsForRepo(store, repo)
    }
    const result = store.deleteProjectHostSetup(args, caller)
    if (!result) {
      throw new Error(`Project host setup not found: ${args.setupId}`)
    }
    if (result.repo) {
      this.retireRepoCatalog(result.repo.id)
    }
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    return result
  }

  // Invalidate shared repo-id scan caches on desktop and runtime, regardless of path/kind.
  private retireRepoCatalog(repoId: string): void {
    runWorktreeChangeInvalidators(repoId)
    invalidateAuthorizedRootsCache()
  }

  // The exact host row the store will delete, never its same-id sibling.
  private findSetupRepo(target: ProjectHostSetupTarget): Repo | undefined {
    const setup = findProjectHostSetup(this.listSetups(), target)
    return setup?.repoId
      ? this.deps
          .listRepos()
          .find(
            (entry) => entry.id === setup.repoId && getRepoExecutionHostId(entry) === setup.hostId
          )
      : undefined
  }

  // Only explicit force:false adds refusal; omission preserves older clients' delete behavior.
  private assertSetupRemovalIsUnused(store: RuntimeStore, repo: Repo): void {
    const refusal = describeProjectRemovalRefusal({
      liveTerminals: this.deps.countLiveTerminalsForRepo(repo),
      workspacesWithMetadata: countRepoWorkspacesWithMetadata(
        repo,
        // Read host-qualified: sibling same-path rows may exist only in canonical maps.
        readAllWorktreeMetaForRepo(store, repo)
      )
    })
    if (refusal) {
      throw new Error(refusal)
    }
  }

  private async completeSetup(
    args: ProjectHostSetupExistingFolderArgs,
    initialRepo: Repo,
    folderRemote: Pick<Repo, 'gitRemoteIdentity'>,
    setup: ProjectAdd
  ): Promise<ProjectHostSetupResult> {
    const store = this.deps.getStore()
    try {
      const { linkImportedFolderToProject } =
        await import('../../workspaces/catalog/imported-folder-project-link')
      const repo = await linkImportedFolderToProject(
        this.deps.getStore,
        initialRepo,
        folderRemote,
        args,
        this.deps
      )
      const hostSetup = getProjectHostSetupForRepo(this.listSetups(), repo)
      const project = this.listProjects().find((entry) => entry.id === hostSetup.projectId)
      if (!project) {
        throw new Error(
          `Project setup was created without a project record: ${hostSetup.projectId}`
        )
      }
      if (repo.linkedFolderProjectId) {
        this.deps.invalidateResolvedWorktrees()
        this.deps.invalidateWorktreeScan(repo.id)
      }
      if (store) {
        keepProjectRow(store, repo)
      }
      return { project, setup: hostSetup, repo }
    } catch (error) {
      if (releaseProjectRow(store, initialRepo, setup)) {
        this.deps.invalidateResolvedWorktrees()
        this.deps.invalidateWorktreeScan(initialRepo.id)
        invalidateAuthorizedRootsCache()
      }
      throw error
    } finally {
      this.deps.notifyReposChanged()
    }
  }
}
