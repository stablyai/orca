import type { ProjectRemovalCaller } from '../../tracking-repos/project-removal-caller'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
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
} from '#shared/project/project-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { RepoHostTarget } from '#shared/repository/repo-host-identity'
import { ProjectGroupPersistenceOperations } from '../../tracking-repos/project-group-operations'
import { FolderWorkspacePersistenceOperations } from '../../restoring-sessions/folder-workspace-operations'
import { ProjectHostPersistenceOperations } from '../../tracking-repos/project-host-operations'

import type { StoreRuntimeState } from '../store-runtime-state'

import type { RepoCatalog } from './repo-catalog'
import type { RepoLifecycleOperations } from './repo-lifecycle-operations'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import type { MetadataLineageOperations } from '../workspace-lineage/metadata-lineage-operations'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { dropOrcadTerminalRestoreHintsForWorktrees } from '../../migrating-orcad-catalog/terminal-history/orcad-terminal-restore-hint-store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { keepsWslMovedFolderSessions } from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { removeWslMovedRows } from '../../moving-wsl-projects/cutover-recovery/wsl-move-moved-row-purge'
import {
  applyWslMoveRetainedMarks,
  type WslMoveRetainedMark
} from '../../moving-wsl-projects/cutover-recovery/wsl-move-retained-marks'
import {
  FOLDER_SCAN_UPGRADE_SAVE_DOMAINS,
  upgradeFolderScanGroupToMultiRepoProject,
  type FolderScanGroupUpgradeResult
} from '../profile-loading/folder-scan-group-project-migration'

type ProjectCollectionOperationsRuntime = Pick<
  StoreRuntimeState,
  'listeners' | 'state' | 'orcadTerminalRestoreHints'
>

export class ProjectCollectionOperations {
  private projectHosts: ProjectHostPersistenceOperations | null = null
  private projectGroups: ProjectGroupPersistenceOperations | null = null
  private folderWorkspaces: FolderWorkspacePersistenceOperations | null = null

  constructor(
    private readonly runtime: ProjectCollectionOperationsRuntime,
    private readonly catalog: RepoCatalog,
    private readonly repos: RepoLifecycleOperations,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly metadata: MetadataLineageOperations,
    private readonly gitUsernameCache: Map<string, string>
  ) {}

  updateLocalForgottenPaths(
    ...args: Parameters<ProjectHostPersistenceOperations['updateLocalForgottenPaths']>
  ) {
    return this.hosts().updateLocalForgottenPaths(...args)
  }

  getRepos(): Repo[] {
    return this.hosts().getRepos()
  }

  getProjectOwner(repoId: string) {
    const { projectHostSetups, projects } = this.runtime.state
    let setupIndex = projectHostSetups.findIndex((row) => row.repoId === repoId)
    const setup = projectHostSetups[setupIndex]
    if (!setup) {
      return undefined
    }
    let projectIndex = projects.findIndex((row) => row.id === setup.projectId)
    const project = projects[projectIndex]
    if (!project) {
      return undefined
    }
    const { id: setupId, projectId, updatedAt } = setup
    // Repo writes rebuild the catalog. Reuse each position until its row moves.
    const current = () => {
      const { projectHostSetups, projects } = this.runtime.state
      let liveSetup = projectHostSetups[setupIndex]
      if (liveSetup?.id !== setupId) {
        setupIndex = projectHostSetups.findIndex((row) => row.id === setupId)
        liveSetup = projectHostSetups[setupIndex]
      }
      if (
        liveSetup?.repoId !== repoId ||
        liveSetup.projectId !== projectId ||
        liveSetup.updatedAt !== updatedAt
      ) {
        return undefined
      }
      let liveProject = projects[projectIndex]
      if (liveProject?.id !== projectId) {
        projectIndex = projects.findIndex((row) => row.id === projectId)
        liveProject = projects[projectIndex]
      }
      return liveProject ? { setup: liveSetup, project: liveProject } : undefined
    }
    return { setup, project, current }
  }

  getProjects(): Project[] {
    return this.hosts().getProjects()
  }

  createProject(args: ProjectCreateArgs): Project {
    return this.hosts().createProject(args)
  }

  deleteStandaloneProject(target: { projectId: string }): Project | null {
    return this.hosts().deleteStandaloneProject(target)
  }

  updateProject(id: string, updates: ProjectUpdateArgs['updates']): Project | null {
    return this.hosts().updateProject(id, updates)
  }

  upgradeProjectGroupToMultiRepoProject(target: { groupId: string }): FolderScanGroupUpgradeResult {
    const result = upgradeFolderScanGroupToMultiRepoProject(this.runtime.state, target.groupId, {
      allowCustomHooks: true
    })
    if (result.upgraded) {
      this.scheduling.scheduleSave(FOLDER_SCAN_UPGRADE_SAVE_DOMAINS)
    }
    return result
  }

  getProjectHostSetups(): ProjectHostSetup[] {
    return this.hosts().getProjectHostSetups()
  }

  createProjectHostSetup(args: ProjectHostSetupCreateArgs): ProjectHostSetupCreateResult | null {
    return this.hosts().createProjectHostSetup(args)
  }

  updateProjectHostSetup(args: ProjectHostSetupUpdateArgs): ProjectHostSetupUpdateResult | null {
    return this.hosts().updateProjectHostSetup(args)
  }

  deleteProjectHostSetup(
    args: ProjectHostSetupDeleteArgs,
    caller?: ProjectRemovalCaller
  ): ProjectHostSetupDeleteResult | null {
    return this.hosts().deleteProjectHostSetup(args, caller)
  }

  getRepoCount(): number {
    return this.hosts().getRepoCount()
  }

  getRepo(id: string): Repo | undefined {
    return this.hosts().getRepo(id)
  }

  getRepoForHost(id: string, hostId: ExecutionHostId): Repo | undefined {
    return this.hosts().getRepoForHost(id, hostId)
  }

  getRepoRegistrations(id: string): readonly RepoHostTarget[] {
    return this.hosts().getRepoRegistrations(id)
  }

  setResolvedRepoGitUsername(
    target: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
    username: string
  ): boolean {
    return this.hosts().setResolvedRepoGitUsername(target, username)
  }

  getProjectGroup(id: string): ProjectGroup | undefined {
    return this.groups().getProjectGroup(id)
  }

  getProjectGroups(): ProjectGroup[] {
    return this.groups().getProjectGroups()
  }

  createProjectGroup(
    input: Parameters<ProjectGroupPersistenceOperations['createProjectGroup']>[0]
  ): ProjectGroup {
    return this.groups().createProjectGroup(input)
  }

  updateProjectGroup(
    groupId: string,
    updates: Parameters<ProjectGroupPersistenceOperations['updateProjectGroup']>[1]
  ): ProjectGroup | null {
    return this.groups().updateProjectGroup(groupId, updates)
  }

  setProjectGroupParents(
    moves: Parameters<ProjectGroupPersistenceOperations['setProjectGroupParents']>[0]
  ): ProjectGroup[] {
    return this.groups().setProjectGroupParents(moves)
  }

  deleteProjectGroup(groupId: string): boolean {
    return this.groups().deleteProjectGroup(groupId)
  }

  updateProjectGroups(
    mutations: Parameters<ProjectGroupPersistenceOperations['updateProjectGroups']>[0]
  ): ProjectGroup[] | null {
    return this.groups().updateProjectGroups(mutations)
  }

  getFolderWorkspaces(): FolderWorkspace[] {
    return this.folders().getFolderWorkspaces()
  }

  getFolderWorkspace(id: string): FolderWorkspace | undefined {
    return this.folders().getFolderWorkspace(id)
  }

  createFolderWorkspace(
    input: Parameters<FolderWorkspacePersistenceOperations['createFolderWorkspace']>[0]
  ): FolderWorkspace {
    return this.folders().createFolderWorkspace(input)
  }

  updateFolderWorkspace(
    id: string,
    updates: Parameters<FolderWorkspacePersistenceOperations['updateFolderWorkspace']>[1]
  ): FolderWorkspace | null {
    return this.folders().updateFolderWorkspace(id, updates)
  }

  removeFolderWorkspace(id: string): boolean {
    const operations = this.folders()
    const keepSessions = keepsWslMovedFolderSessions(operations.getFolderWorkspace(id))
    const removed = operations.removeFolderWorkspace(id)
    if (removed && !keepSessions) {
      const workspaceKey = folderWorkspaceKey(id)
      dropOrcadTerminalRestoreHintsForWorktrees(
        this.runtime.orcadTerminalRestoreHints,
        (worktreeId) => worktreeId === workspaceKey
      )
    }
    return removed
  }

  moveProjectToGroup(target: RepoHostTarget, groupId: string | null, order?: number): Repo | null {
    return this.folders().moveProjectToGroup(target, groupId, order)
  }

  /** The WSL mover's retention pass only; returns how many rows changed. */
  setWslMoveRetainedMarks(marks: readonly WslMoveRetainedMark[]): number {
    const { runtime, scheduling } = this
    return applyWslMoveRetainedMarks(runtime.state, marks, (domains) =>
      scheduling.scheduleSave(domains)
    )
  }

  /** The moved-row purge only: drops local rows, never their sessions or metadata. */
  purgeWslMovedRows(refs: Parameters<typeof removeWslMovedRows>[1]): number {
    const { runtime, scheduling } = this
    return removeWslMovedRows(runtime.state, refs, (domains) => scheduling.scheduleSave(domains))
  }

  private hosts(): ProjectHostPersistenceOperations {
    if (!this.projectHosts) {
      const operations = this.createProjectHostOperations()
      // Repo writes save the `repos` domain; load and migration save everything.
      this.runtime.listeners.onStateWritten((domains) => {
        if (!domains || domains.includes('repos')) {
          operations.invalidateRepoIndex()
        }
      })
      this.projectHosts = operations
    }
    return this.projectHosts
  }

  private createProjectHostOperations(): ProjectHostPersistenceOperations {
    const { runtime, catalog, repos, scheduling } = this
    return new ProjectHostPersistenceOperations({
      // The holder, not its state: load repairs read repos and then replace the state.
      runtime,
      gitUsernameCache: this.gitUsernameCache,
      bumpLocalWorktreeScanGeneration,
      hydrateRepo: (repo) => catalog.hydrateRepo(repo),
      updateRepoBackedProjectHostSetup: (setup, repo, updates) =>
        catalog.updateRepoBackedProjectHostSetup(setup, repo, updates),
      updateIndependentProjectHostSetup: (setup, updates) =>
        catalog.updateIndependentProjectHostSetup(setup, updates),
      removeProjectForHost: (target, caller) => repos.removeProjectForHost(target, caller),
      scheduleSave: (domains, options) =>
        scheduling.scheduleSave(domains, undefined, undefined, options)
    })
  }

  private groups(): ProjectGroupPersistenceOperations {
    this.projectGroups ??= new ProjectGroupPersistenceOperations({
      runtime: this.runtime,
      scheduleSave: (domains, options) =>
        this.scheduling.scheduleSave(domains, undefined, undefined, options),
      removeWorkspaceLineageForRemovedFolder: (folderWorkspaceId) =>
        this.metadata.removeWorkspaceLineageForRemovedFolder(folderWorkspaceId),
      pruneMobileClientTabSelections: (matchesWorktreeId) =>
        this.repos.pruneMobileClientTabSelections(matchesWorktreeId)
    })
    return this.projectGroups
  }

  private folders(): FolderWorkspacePersistenceOperations {
    this.folderWorkspaces ??= new FolderWorkspacePersistenceOperations({
      runtime: this.runtime,
      scheduleSave: (domains, options) =>
        this.scheduling.scheduleSave(domains, undefined, undefined, options),
      removeWorkspaceLineageForRemovedFolder: (folderWorkspaceId) =>
        this.metadata.removeWorkspaceLineageForRemovedFolder(folderWorkspaceId),
      pruneMobileClientTabSelections: (matchesWorktreeId) =>
        this.repos.pruneMobileClientTabSelections(matchesWorktreeId),
      hydrateRepo: (repo) => this.catalog.hydrateRepo(repo)
    })
    return this.folderWorkspaces
  }
}
