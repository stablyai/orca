import { invalidateWorktreeMetaStructureIndex } from '../worktree-metadata/worktree-meta-structure-index'
import { cancelPendingSshProjectCleanup } from '../../leasing-ssh-ptys/ssh-target-state'
import { notifyOwnershipItemGone } from '../../window-ownership-item-gone'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RepoHostTarget } from '../../../../shared/repository/repo-host-identity'
import {
  removeRepoFromHostWorkspaceSessions,
  removeRepoFromWorkspaceSession
} from '../../../orca-profiles/project-transfer/profile-project-session-state'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  collectRemovedRepoWorktreeMetaIds,
  scheduleScopedRepoRemovalSaves
} from './repo-removal-save-scope'
import { ownedByPairedHost } from '../../restoring-sessions/persisted-repo-workspace-keys'
import { pruneWorktreeStateForRepo } from '../../tracking-repos/repo-worktree-pruning'
import { removeLocalTasksOfRepoProjects } from '../../tracking-repos/local-task-project-changes'
import { collectDeregisteredRepoIds } from '../../tracking-repos/deregistered-repo-residue'
import type { ProjectRemovalCaller } from '../../tracking-repos/project-removal-caller'
import { startSpan } from '../../../observability/tracer'
import { retireLocalWorktreeMetadataPruneStateForRepo } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { releaseWslStoppedWorktreeRescan } from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import type { RepoUpdatePersistenceOperations } from '../../tracking-repos/repo-update-operations'
import {
  bumpLocalWorktreeScanGeneration,
  retireLocalWorktreeScanGeneration
} from '../../../workspaces/catalog/local-worktree-scan-generation'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { pruneDeregisteredRepoUiResidue } from './repo-lifecycle-ui-residue'
import {
  canProveRepoIdsNotWslMoved,
  mayBeWslMovedRepo
} from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { isWslMoveProjectSessionFrozen } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { dropOrcadTerminalRestoreHintsForWorktrees } from '../../migrating-orcad-catalog/terminal-history/orcad-terminal-restore-hint-store'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  applyNewWindowsDriveProjectDefault,
  withoutWslRuntimeRetiredNotices
} from '../../../wsl/filesystem/wsl-drive-project-new-default'
import { trackNewDriveProjectPin } from '../../../wsl/filesystem/wsl-drive-project-pending-pin'
import { assertNewProjectNotInOfflineWsl } from '../../../wsl/host-lifecycle/wsl-offline-project-admission'
import { assertNotInLeavingBotHome } from '../../../bots/workspaces/bot-home'
import { bindProjectMembersToRepoPath } from './removed-repo-project-members'
import type { RepoCatalog } from './repo-catalog'
import type { StoreRuntimeState } from '../store-runtime-state'

type RepoLifecycleOperationsRuntime = Pick<
  StoreRuntimeState,
  'heldLayouts' | 'load' | 'orcadTerminalRestoreHints' | 'settingsListeners' | 'state'
>

// A paused WSL move keeps its local rows for a downgrade.
function removeLocalRepoSession(
  session: WorkspaceSessionState,
  repoId: string
): WorkspaceSessionState {
  return isWslMoveProjectSessionFrozen({ repoId }) || mayBeWslMovedRepo(repoId)
    ? session
    : removeRepoFromWorkspaceSession(session, repoId)
}
// A paired server's repos are not in `state.repos`, so a removal here says nothing about its partition.
function removeRepoFromOwnedHostSessions(
  sessions: StoreRuntimeState['state']['workspaceSessionsByHostId'],
  repoId: string
): NonNullable<StoreRuntimeState['state']['workspaceSessionsByHostId']> {
  const paired = Object.entries(sessions ?? {}).filter(([hostId]) => ownedByPairedHost(hostId))
  return {
    ...removeRepoFromHostWorkspaceSessions(sessions, repoId),
    ...Object.fromEntries(paired)
  }
}

function countSessionTerminalTabs(session: WorkspaceSessionState): number {
  let count = 0
  for (const tabs of Object.values(session.tabsByWorktree)) {
    count += tabs.length
  }
  return count
}

export class RepoLifecycleOperations {
  constructor(
    private readonly runtime: RepoLifecycleOperationsRuntime,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly catalog: RepoCatalog
  ) {}

  addRepo(repo: Repo): void {
    assertNewProjectNotInOfflineWsl(repo)
    assertNotInLeavingBotHome(this.runtime.state.bots, repo.path)
    bumpLocalWorktreeScanGeneration(repo.id)
    this.catalog.addRepo(repo)
    const host = parseExecutionHostId(getRepoExecutionHostId(repo))
    if (
      host?.kind === 'ssh' &&
      cancelPendingSshProjectCleanup(this.runtime.state, host.targetId, repo.id)
    ) {
      this.scheduling.scheduleSave(['sshTargets'])
    }
    // Every add path lands here (clone, create, CLI, mobile); the desktop shows the notice once.
    const notice = applyNewWindowsDriveProjectDefault(
      () => this.runtime.state,
      repo,
      (update, repoIds) => {
        // A runtime write re-routes the project's worktrees, as every other runtime write does.
        for (const repoId of repoIds) {
          bumpLocalWorktreeScanGeneration(repoId)
        }
        this.saveSettingsChange(update, ['projects', 'settings'])
      }
    )
    if (notice.now) {
      this.saveSettingsChange(notice.now, ['projects', 'settings'])
    }
    // Root preparation, which every add path runs next, waits for the lookup (5 s at most).
    trackNewDriveProjectPin(repo.id, notice.settled)
  }

  reorderRepos(orderedIds: string[]): boolean {
    return this.catalog.reorderRepos(orderedIds)
  }

  reorderReposForHost(orderedIds: string[], hostId: ExecutionHostId): boolean {
    return this.catalog.reorderReposForHost(orderedIds, hostId)
  }

  removeProjectForHost(target: RepoHostTarget, caller?: ProjectRemovalCaller): void {
    const id = target.id
    const hostId = getRepoExecutionHostId(target)
    const { runtime, scheduling } = this
    const { state } = runtime
    const wasTwinRepo = state.repos.filter((repo) => repo.id === id).length > 1
    const prevLocal = state.workspaceSession
    const prevByHost = state.workspaceSessionsByHostId
      ? { ...state.workspaceSessionsByHostId }
      : undefined
    const removedRepo = state.repos.find(
      (repo) => repo.id === id && getRepoExecutionHostId(repo) === hostId
    )
    state.repos = state.repos.filter((r) => !(r.id === id && getRepoExecutionHostId(r) === hostId))
    if (removedRepo) {
      startSpan('project.removed', {
        attributes: { caller, projectsLeft: state.repos.length }
      }).end()
      bumpLocalWorktreeScanGeneration(id)
    }
    const idStillPresent = state.repos.some((r) => r.id === id)
    if (!idStillPresent) {
      const notice = withoutWslRuntimeRetiredNotices(this.runtime.state.settings, [id])
      if (notice) {
        this.saveSettingsChange(notice, ['settings'])
      }
      retireLocalWorktreeScanGeneration(id)
      releaseWslStoppedWorktreeRescan(id)
      this.dropRestoreHints(id)
      delete state.sparsePresetsByRepo[id]
      delete state.retiredWorktreeNamesByRepo?.[id]
    }
    const { projects, projectHostSetups, localTasksByProject } = state
    this.catalog.syncProjectHostSetups()
    this.removeLocalTasks(id, { projects, projectHostSetups, localTasksByProject })
    // Paired repos may be absent locally while same-ID rows remain on another host; prune only this host.
    const pairedHost = parseExecutionHostId(hostId)?.kind === 'runtime'
    if (removedRepo && !idStillPresent && !pairedHost) {
      bindProjectMembersToRepoPath(state.projects, removedRepo)
    }
    const pruneHostId = idStillPresent || pairedHost ? hostId : null
    const removedWorktreeMetaIds = collectRemovedRepoWorktreeMetaIds(
      state.worktreeMeta,
      id,
      pruneHostId
    )
    this.pruneWorktreeState(id, pruneHostId)
    if (!idStillPresent && !pairedHost) {
      state.workspaceSession = removeLocalRepoSession(state.workspaceSession, id)
      state.workspaceSessionsByHostId = removeRepoFromOwnedHostSessions(
        state.workspaceSessionsByHostId,
        id
      )
    } else if (pairedHost) {
      const session = state.workspaceSessionsByHostId?.[hostId]
      if (session) {
        const updated = removeRepoFromWorkspaceSession(session, id)
        if (updated !== session) {
          state.workspaceSessionsByHostId = {
            ...state.workspaceSessionsByHostId,
            [hostId]: updated
          }
        }
      }
    }

    scheduleScopedRepoRemovalSaves({
      scheduling,
      runtime,
      repoId: id,
      prevLocal,
      prevByHost,
      removedWorktreeMetaIds,
      wasTwinRepo,
      idStillPresent,
      pairedHost
    })

    notifyOwnershipItemGone({ kind: 'project', hostId, repoId: id })
  }

  /** Starts from the tasks before the sync, which treats a gone project as renamed, not removed. */
  private removeLocalTasks(
    repoId: string,
    previous: Pick<PersistedState, 'projects' | 'projectHostSetups' | 'localTasksByProject'>
  ): void {
    const { state } = this.runtime
    const localTasks = removeLocalTasksOfRepoProjects(
      previous.localTasksByProject,
      repoId,
      previous,
      state
    )
    if (localTasks !== state.localTasksByProject) {
      state.localTasksByProject = localTasks
      this.scheduling.scheduleSave(['localTasksByProject'])
    }
  }

  /** Sweep unregistered local repos at load; unpaired remote absence cannot prove deletion. */
  sweepDeregisteredRepoResidue(): string[] {
    const { runtime } = this
    const { state } = runtime
    runtime.load.recordReposUnmoved(canProveRepoIdsNotWslMoved())
    const orphanRepoIds = collectDeregisteredRepoIds(state)
    if (orphanRepoIds.size === 0) {
      return []
    }
    const tabCountBefore = countSessionTerminalTabs(state.workspaceSession)
    for (const repoId of orphanRepoIds) {
      retireLocalWorktreeScanGeneration(repoId)
      releaseWslStoppedWorktreeRescan(repoId)
      this.dropRestoreHints(repoId)
      this.pruneWorktreeState(repoId, null)
      state.workspaceSession = removeLocalRepoSession(state.workspaceSession, repoId)
      state.workspaceSessionsByHostId = removeRepoFromOwnedHostSessions(
        state.workspaceSessionsByHostId,
        repoId
      )
    }
    pruneDeregisteredRepoUiResidue(state.ui, orphanRepoIds)
    console.info(
      `[persistence] swept residue of ${orphanRepoIds.size} deregistered repo(s), dropping ${tabCountBefore - countSessionTerminalTabs(state.workspaceSession)} local terminal tab(s):`,
      [...orphanRepoIds]
    )
    return [...orphanRepoIds]
  }

  updateRepo(
    target: RepoHostTarget,
    updates: Parameters<RepoUpdatePersistenceOperations['updateRepo']>[1]
  ): Repo | null {
    return this.catalog.updateRepo(target, updates)
  }

  pruneMobileClientTabSelections(isRemoved: (worktreeId: string) => boolean): void {
    const { state } = this.runtime
    for (const [clientNavigationId, selectionsByWorktree] of Object.entries(
      state.mobileClientTabSelectionsByDeviceId ?? {}
    )) {
      for (const worktreeId of Object.keys(selectionsByWorktree)) {
        if (isRemoved(worktreeId)) {
          delete selectionsByWorktree[worktreeId]
        }
      }
      if (Object.keys(selectionsByWorktree).length === 0) {
        delete state.mobileClientTabSelectionsByDeviceId?.[clientNavigationId]
      }
    }
  }

  private saveSettingsChange(updates: Partial<GlobalSettings>, domains: string[]): void {
    const { settingsListeners, state } = this.runtime
    Object.assign(state.settings, updates)
    this.scheduling.scheduleSave(domains)
    settingsListeners.settingsChanged(updates, () => state.settings)
  }

  private dropRestoreHints(repoId: string): void {
    dropOrcadTerminalRestoreHintsForWorktrees(
      this.runtime.orcadTerminalRestoreHints,
      (worktreeId) => getRepoIdFromWorktreeId(worktreeId) === repoId
    )
  }

  private pruneWorktreeState(repoId: string, hostId: ExecutionHostId | null): void {
    const { state } = this.runtime
    pruneWorktreeStateForRepo(state, repoId, hostId, (matchesWorktreeId) =>
      this.pruneMobileClientTabSelections(matchesWorktreeId)
    )
    invalidateWorktreeMetaStructureIndex(state.worktreeMeta)
    retireLocalWorktreeMetadataPruneStateForRepo(repoId, hostId)
  }
}
