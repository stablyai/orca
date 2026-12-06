import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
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
} from '../../../../shared/project/project-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../../shared/repository/repo-host-identity'
import { ProjectGroupPersistenceOperations } from '../../tracking-repos/project-group-operations'
import { FolderWorkspacePersistenceOperations } from '../../restoring-sessions/folder-workspace-operations'
import { ProjectHostPersistenceOperations } from '../../tracking-repos/project-host-operations'

import type { StoreRuntimeState } from '../store-runtime-state'

import {
  type RepoLifecycleOperations,
  hydrateRepo,
  updateRepoBackedProjectHostSetup,
  updateIndependentProjectHostSetup,
  pruneMobileClientTabSelections
} from './repo-lifecycle-operations'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import {
  type MetadataLineageOperations,
  removeWorkspaceLineageForRemovedFolder
} from '../workspace-lineage/metadata-lineage-operations'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { dropOrcadTerminalRestoreHintsForWorktrees } from '../../migrating-orcad-catalog/terminal-history/orcad-terminal-restore-hint-store'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { keepsWslMovedFolderSessions } from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { removeWslMovedRows } from '../../moving-wsl-projects/cutover-recovery/wsl-move-moved-row-purge'
import { relocateFolderProjectRecord } from './relocate-folder-project-record'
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
  | 'folderWorkspaceOperations'
  | 'gitUsernameCache'
  | 'heldLayouts'
  | 'projectGroupOperations'
  | 'projectHostOperations'
  | 'state'
  | 'stateWriteListeners'
  | 'orcadTerminalRestoreHints'
>

const projectCollectionOperationsContext = Symbol('ProjectCollectionOperations')
type ProjectCollectionOperationsContext = {
  runtime: ProjectCollectionOperationsRuntime
  repos: RepoLifecycleOperations
  scheduling: WriteSchedulingOperations
  metadata: MetadataLineageOperations
}

export class ProjectCollectionOperations {
  readonly [projectCollectionOperationsContext]: ProjectCollectionOperationsContext

  constructor(
    runtime: ProjectCollectionOperationsRuntime,
    repos: RepoLifecycleOperations,
    scheduling: WriteSchedulingOperations,
    metadata: MetadataLineageOperations
  ) {
    this[projectCollectionOperationsContext] = {
      runtime,
      repos,
      scheduling,
      metadata
    }
  }

  updateLocalForgottenPaths(
    ...args: Parameters<ProjectHostPersistenceOperations['updateLocalForgottenPaths']>
  ) {
    return getProjectHostOperations(this).updateLocalForgottenPaths(...args)
  }

  getRepos(): Repo[] {
    return getProjectHostOperations(this).getRepos()
  }

  getProjects(): Project[] {
    return getProjectHostOperations(this).getProjects()
  }

  createProject(args: ProjectCreateArgs): Project {
    return getProjectHostOperations(this).createProject(args)
  }

  deleteStandaloneProject(target: { projectId: string }): Project | null {
    return getProjectHostOperations(this).deleteStandaloneProject(target)
  }

  updateProject(id: string, updates: ProjectUpdateArgs['updates']): Project | null {
    return getProjectHostOperations(this).updateProject(id, updates)
  }

  upgradeProjectGroupToMultiRepoProject(target: { groupId: string }): FolderScanGroupUpgradeResult {
    const context = this[projectCollectionOperationsContext]
    const result = upgradeFolderScanGroupToMultiRepoProject(context.runtime.state, target.groupId, {
      allowCustomHooks: true
    })
    if (result.upgraded) {
      scheduleSave(context.scheduling, FOLDER_SCAN_UPGRADE_SAVE_DOMAINS)
    }
    return result
  }

  getProjectHostSetups(): ProjectHostSetup[] {
    return getProjectHostOperations(this).getProjectHostSetups()
  }

  createProjectHostSetup(args: ProjectHostSetupCreateArgs): ProjectHostSetupCreateResult | null {
    return getProjectHostOperations(this).createProjectHostSetup(args)
  }

  updateProjectHostSetup(args: ProjectHostSetupUpdateArgs): ProjectHostSetupUpdateResult | null {
    return getProjectHostOperations(this).updateProjectHostSetup(args)
  }

  deleteProjectHostSetup(args: ProjectHostSetupDeleteArgs): ProjectHostSetupDeleteResult | null {
    return getProjectHostOperations(this).deleteProjectHostSetup(args)
  }

  relocateFolderProject(repo: Repo, path: string): { oldId: string; newId: string }[] {
    return relocateFolderProjectRecord(this[projectCollectionOperationsContext], repo, path)
  }

  getRepoCount(): number {
    return getProjectHostOperations(this).getRepoCount()
  }

  getRepo(id: string): Repo | undefined {
    return getProjectHostOperations(this).getRepo(id)
  }

  getRepoForHost(id: string, hostId: ExecutionHostId): Repo | undefined {
    return getProjectHostOperations(this).getRepoForHost(id, hostId)
  }

  getRepoRegistrations(id: string): readonly RepoHostTarget[] {
    return getProjectHostOperations(this).getRepoRegistrations(id)
  }

  setResolvedRepoGitUsername(
    target: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
    username: string
  ): boolean {
    return getProjectHostOperations(this).setResolvedRepoGitUsername(target, username)
  }

  getProjectGroup(id: string): ProjectGroup | undefined {
    return getProjectGroupOperations(this).getProjectGroup(id)
  }

  getProjectGroups(): ProjectGroup[] {
    return getProjectGroupOperations(this).getProjectGroups()
  }

  createProjectGroup(
    input: Parameters<ProjectGroupPersistenceOperations['createProjectGroup']>[0]
  ): ProjectGroup {
    return getProjectGroupOperations(this).createProjectGroup(input)
  }

  updateProjectGroup(
    groupId: string,
    updates: Parameters<ProjectGroupPersistenceOperations['updateProjectGroup']>[1]
  ): ProjectGroup | null {
    return getProjectGroupOperations(this).updateProjectGroup(groupId, updates)
  }

  setProjectGroupParents(
    moves: Parameters<ProjectGroupPersistenceOperations['setProjectGroupParents']>[0]
  ): ProjectGroup[] {
    return getProjectGroupOperations(this).setProjectGroupParents(moves)
  }

  deleteProjectGroup(groupId: string): boolean {
    return getProjectGroupOperations(this).deleteProjectGroup(groupId)
  }

  updateProjectGroups(
    mutations: Parameters<ProjectGroupPersistenceOperations['updateProjectGroups']>[0]
  ): ProjectGroup[] | null {
    return getProjectGroupOperations(this).updateProjectGroups(mutations)
  }

  getFolderWorkspaces(): FolderWorkspace[] {
    return getFolderWorkspaceOperations(this).getFolderWorkspaces()
  }

  getFolderWorkspace(id: string): FolderWorkspace | undefined {
    return getFolderWorkspaceOperations(this).getFolderWorkspace(id)
  }

  createFolderWorkspace(
    input: Parameters<FolderWorkspacePersistenceOperations['createFolderWorkspace']>[0]
  ): FolderWorkspace {
    return getFolderWorkspaceOperations(this).createFolderWorkspace(input)
  }

  updateFolderWorkspace(
    id: string,
    updates: Parameters<FolderWorkspacePersistenceOperations['updateFolderWorkspace']>[1]
  ): FolderWorkspace | null {
    return getFolderWorkspaceOperations(this).updateFolderWorkspace(id, updates)
  }

  removeFolderWorkspace(id: string): boolean {
    const operations = getFolderWorkspaceOperations(this)
    const keepSessions = keepsWslMovedFolderSessions(operations.getFolderWorkspace(id))
    const removed = operations.removeFolderWorkspace(id)
    if (removed && !keepSessions) {
      const workspaceKey = folderWorkspaceKey(id)
      dropOrcadTerminalRestoreHintsForWorktrees(
        this[projectCollectionOperationsContext].runtime.orcadTerminalRestoreHints,
        (worktreeId) => worktreeId === workspaceKey
      )
    }
    return removed
  }

  moveProjectToGroup(target: RepoHostTarget, groupId: string | null, order?: number): Repo | null {
    return getFolderWorkspaceOperations(this).moveProjectToGroup(target, groupId, order)
  }

  /** The WSL mover's retention pass only; returns how many rows changed. */
  setWslMoveRetainedMarks(marks: readonly WslMoveRetainedMark[]): number {
    const { runtime, scheduling } = this[projectCollectionOperationsContext]
    return applyWslMoveRetainedMarks(runtime.state, marks, (domains) =>
      scheduleSave(scheduling, domains)
    )
  }

  /** The moved-row purge only: drops local rows, never their sessions or metadata. */
  purgeWslMovedRows(refs: Parameters<typeof removeWslMovedRows>[1]): number {
    const { runtime, scheduling } = this[projectCollectionOperationsContext]
    return removeWslMovedRows(runtime.state, refs, (domains) => scheduleSave(scheduling, domains))
  }
}

export function getProjectHostOperations(
  owner: ProjectCollectionOperations
): ProjectHostPersistenceOperations {
  const { runtime } = owner[projectCollectionOperationsContext]
  if (!runtime.projectHostOperations) {
    const operations = createProjectHostOperations(owner)
    // Repo writes save the `repos` domain; load and migration save everything.
    runtime.stateWriteListeners.add((domains) => {
      if (!domains || domains.includes('repos')) {
        operations.invalidateRepoIndex()
      }
    })
    runtime.projectHostOperations = operations
  }
  return runtime.projectHostOperations
}

function createProjectHostOperations(
  owner: ProjectCollectionOperations
): ProjectHostPersistenceOperations {
  const { runtime, repos, scheduling } = owner[projectCollectionOperationsContext]
  return new ProjectHostPersistenceOperations({
    state: runtime.state,
    gitUsernameCache: runtime.gitUsernameCache,
    bumpLocalWorktreeScanGeneration,
    hydrateRepo: (repo) => hydrateRepo(repos, repo),
    updateRepoBackedProjectHostSetup: (setup, repo, updates) =>
      updateRepoBackedProjectHostSetup(repos, setup, repo, updates),
    updateIndependentProjectHostSetup: (setup, updates) =>
      updateIndependentProjectHostSetup(repos, setup, updates),
    removeProjectForHost: (target) => repos.removeProjectForHost(target),
    scheduleSave: (domains, options) =>
      scheduleSave(scheduling, domains, undefined, undefined, options)
  })
}

export function getProjectGroupOperations(
  owner: ProjectCollectionOperations
): ProjectGroupPersistenceOperations {
  owner[projectCollectionOperationsContext].runtime.projectGroupOperations ??=
    new ProjectGroupPersistenceOperations({
      state: owner[projectCollectionOperationsContext].runtime.state,
      scheduleSave: (domains) =>
        scheduleSave(owner[projectCollectionOperationsContext].scheduling, domains),
      removeWorkspaceLineageForRemovedFolder: (folderWorkspaceId) =>
        removeWorkspaceLineageForRemovedFolder(
          owner[projectCollectionOperationsContext].metadata,
          folderWorkspaceId
        ),
      pruneMobileClientTabSelections: (matchesWorktreeId) =>
        pruneMobileClientTabSelections(
          owner[projectCollectionOperationsContext].repos,
          matchesWorktreeId
        )
    })
  return owner[projectCollectionOperationsContext].runtime.projectGroupOperations
}

export function getFolderWorkspaceOperations(
  owner: ProjectCollectionOperations
): FolderWorkspacePersistenceOperations {
  owner[projectCollectionOperationsContext].runtime.folderWorkspaceOperations ??=
    new FolderWorkspacePersistenceOperations({
      state: owner[projectCollectionOperationsContext].runtime.state,
      scheduleSave: (domains, options) =>
        scheduleSave(
          owner[projectCollectionOperationsContext].scheduling,
          domains,
          undefined,
          undefined,
          options
        ),
      removeWorkspaceLineageForRemovedFolder: (folderWorkspaceId) =>
        removeWorkspaceLineageForRemovedFolder(
          owner[projectCollectionOperationsContext].metadata,
          folderWorkspaceId
        ),
      pruneMobileClientTabSelections: (matchesWorktreeId) =>
        pruneMobileClientTabSelections(
          owner[projectCollectionOperationsContext].repos,
          matchesWorktreeId
        ),
      hydrateRepo: (repo) => hydrateRepo(owner[projectCollectionOperationsContext].repos, repo)
    })
  return owner[projectCollectionOperationsContext].runtime.folderWorkspaceOperations
}
