import { invalidateWorktreeMetaStructureIndex } from '../worktree-metadata/worktree-meta-structure-index'
import { notifyOwnershipItemGone } from '../../window-ownership-item-gone'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PendingProjectChatRelocation, Repo } from '../../../../shared/repository/repo-types'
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
import { pruneWorktreeStateForRepo as pruneWorktreeStateForRepoOperation } from '../../tracking-repos/repo-worktree-pruning'
import { collectDeregisteredRepoIds } from '../../tracking-repos/deregistered-repo-residue'
import { retireLocalWorktreeMetadataPruneStateForRepo } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { releaseWslStoppedWorktreeRescan } from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import type { RepoUpdatePersistenceOperations } from '../../tracking-repos/repo-update-operations'
import {
  bumpLocalWorktreeScanGeneration,
  retireLocalWorktreeScanGeneration
} from '../../../workspaces/catalog/local-worktree-scan-generation'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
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
import {
  getRepoOrderOperations,
  getRepoUpdateOperations,
  repoLifecycleOperationsContext,
  syncProjectHostSetupCompatibilityState,
  type RepoLifecycleOperationsContext,
  type RepoLifecycleOperationsRuntime
} from './repo-lifecycle-delegates'

export {
  getProjectHostSetupOperations,
  getRepoOrderOperations,
  getRepoUpdateOperations,
  hydrateRepo,
  syncProjectHostSetupCompatibilityState,
  updateIndependentProjectHostSetup,
  updateRepoBackedProjectHostSetup
} from './repo-lifecycle-delegates'

function saveSettingsChange(
  context: RepoLifecycleOperationsContext,
  updates: Partial<GlobalSettings>,
  domains: string[]
): void {
  Object.assign(context.runtime.state.settings, updates)
  scheduleSave(context.scheduling, domains)
  for (const listener of context.runtime.settingsChangeListeners) {
    listener(updates, context.runtime.state.settings)
  }
}

// A paused WSL move keeps its local rows for a downgrade.
function removeLocalRepoSession(
  session: WorkspaceSessionState,
  repoId: string
): WorkspaceSessionState {
  return isWslMoveProjectSessionFrozen({ repoId }) || mayBeWslMovedRepo(repoId)
    ? session
    : removeRepoFromWorkspaceSession(session, repoId)
}
function countSessionTerminalTabs(session: WorkspaceSessionState): number {
  let count = 0
  for (const tabs of Object.values(session.tabsByWorktree)) {
    count += tabs.length
  }
  return count
}

export class RepoLifecycleOperations {
  readonly [repoLifecycleOperationsContext]: RepoLifecycleOperationsContext

  constructor(runtime: RepoLifecycleOperationsRuntime, scheduling: WriteSchedulingOperations) {
    this[repoLifecycleOperationsContext] = { runtime, scheduling }
  }

  addRepo(repo: Repo): void {
    bumpLocalWorktreeScanGeneration(repo.id)
    getRepoOrderOperations(this).addRepo(repo)
    const context = this[repoLifecycleOperationsContext]
    // Every add path lands here (clone, create, CLI, mobile); the desktop shows the notice once.
    const notice = applyNewWindowsDriveProjectDefault(
      () => context.runtime.state,
      repo,
      (update, repoIds) => {
        // A runtime write re-routes the project's worktrees, as every other runtime write does.
        for (const repoId of repoIds) {
          bumpLocalWorktreeScanGeneration(repoId)
        }
        saveSettingsChange(context, update, ['projects', 'settings'])
      }
    )
    if (notice.now) {
      saveSettingsChange(context, notice.now, ['projects', 'settings'])
    }
    // Root preparation, which every add path runs next, waits for the lookup (5 s at most).
    trackNewDriveProjectPin(repo.id, notice.settled)
  }

  setPendingProjectChatRelocation(
    repo: Repo,
    pending: PendingProjectChatRelocation | undefined
  ): void {
    const { runtime, scheduling } = this[repoLifecycleOperationsContext]
    const hostId = getRepoExecutionHostId(repo)
    const current = runtime.state.repos.find(
      (entry) => entry.id === repo.id && getRepoExecutionHostId(entry) === hostId
    )
    if (!current || current.path !== repo.path) {
      throw new Error('The project changed while relocating native chats.')
    }
    if (pending) {
      current.pendingChatRelocation = pending
    } else {
      delete current.pendingChatRelocation
    }
    scheduleSave(scheduling, ['repos'])
  }

  reorderRepos(orderedIds: string[]): boolean {
    return getRepoOrderOperations(this).reorderRepos(orderedIds)
  }

  reorderReposForHost(orderedIds: string[], hostId: ExecutionHostId): boolean {
    return getRepoOrderOperations(this).reorderReposForHost(orderedIds, hostId)
  }

  removeProjectForHost(target: RepoHostTarget): void {
    const id = target.id
    const context = this[repoLifecycleOperationsContext]
    const hostId = getRepoExecutionHostId(target)
    const { runtime, scheduling } = context
    const { state } = runtime
    const wasTwinRepo = state.repos.filter((repo) => repo.id === id).length > 1
    const prevLocal = state.workspaceSession
    const prevByHost = state.workspaceSessionsByHostId
      ? { ...state.workspaceSessionsByHostId }
      : undefined
    const repoRemoved = state.repos.find(
      (repo) => repo.id === id && getRepoExecutionHostId(repo) === hostId
    )
    if (repoRemoved?.pendingChatRelocation) {
      throw new Error('Finish native chat migration before removing this project.')
    }
    state.repos = state.repos.filter((r) => !(r.id === id && getRepoExecutionHostId(r) === hostId))
    if (repoRemoved) {
      bumpLocalWorktreeScanGeneration(id)
    }
    const idStillPresent = state.repos.some((r) => r.id === id)
    if (!idStillPresent) {
      const notice = withoutWslRuntimeRetiredNotices(context.runtime.state.settings, [id])
      if (notice) {
        saveSettingsChange(context, notice, ['settings'])
      }
      retireLocalWorktreeScanGeneration(id)
      releaseWslStoppedWorktreeRescan(id)
      dropRepoRestoreHints(this, id)
      delete state.sparsePresetsByRepo[id]
      delete state.retiredWorktreeNamesByRepo?.[id]
    }
    syncProjectHostSetupCompatibilityState(this)
    // Paired repos may be absent locally while same-ID rows remain on another host; prune only this host.
    const pairedHost = parseExecutionHostId(hostId)?.kind === 'runtime'
    const pruneHostId = idStillPresent || pairedHost ? hostId : null
    const removedWorktreeMetaIds = collectRemovedRepoWorktreeMetaIds(
      state.worktreeMeta,
      id,
      pruneHostId
    )
    pruneWorktreeStateForRepo(this, id, pruneHostId)
    if (!idStillPresent && !pairedHost) {
      state.workspaceSession = removeLocalRepoSession(state.workspaceSession, id)
      state.workspaceSessionsByHostId = removeRepoFromHostWorkspaceSessions(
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

  /** Sweep unregistered local repos at load; unpaired remote absence cannot prove deletion. */
  sweepDeregisteredRepoResidue(): string[] {
    const { runtime } = this[repoLifecycleOperationsContext]
    const { state } = runtime
    runtime.loadProvedReposUnmoved = canProveRepoIdsNotWslMoved()
    const orphanRepoIds = collectDeregisteredRepoIds(state)
    if (orphanRepoIds.size === 0) {
      return []
    }
    const tabCountBefore = countSessionTerminalTabs(state.workspaceSession)
    for (const repoId of orphanRepoIds) {
      retireLocalWorktreeScanGeneration(repoId)
      releaseWslStoppedWorktreeRescan(repoId)
      dropRepoRestoreHints(this, repoId)
      pruneWorktreeStateForRepo(this, repoId, null)
      state.workspaceSession = removeLocalRepoSession(state.workspaceSession, repoId)
      state.workspaceSessionsByHostId = removeRepoFromHostWorkspaceSessions(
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
    return getRepoUpdateOperations(this).updateRepo(target, updates)
  }
}

function dropRepoRestoreHints(owner: RepoLifecycleOperations, repoId: string): void {
  dropOrcadTerminalRestoreHintsForWorktrees(
    owner[repoLifecycleOperationsContext].runtime.orcadTerminalRestoreHints,
    (worktreeId) => getRepoIdFromWorktreeId(worktreeId) === repoId
  )
}

export function pruneWorktreeStateForRepo(
  owner: RepoLifecycleOperations,
  id: string,
  hostId: ExecutionHostId | null
): void {
  const { state } = owner[repoLifecycleOperationsContext].runtime
  pruneWorktreeStateForRepoOperation(state, id, hostId, (matchesWorktreeId) =>
    pruneMobileClientTabSelections(owner, matchesWorktreeId)
  )
  invalidateWorktreeMetaStructureIndex(state.worktreeMeta)
  retireLocalWorktreeMetadataPruneStateForRepo(id, hostId)
}

export function pruneMobileClientTabSelections(
  owner: RepoLifecycleOperations,
  matchesWorktreeId: (worktreeId: string) => boolean
): void {
  for (const [clientNavigationId, selectionsByWorktree] of Object.entries(
    owner[repoLifecycleOperationsContext].runtime.state.mobileClientTabSelectionsByDeviceId ?? {}
  )) {
    for (const worktreeId of Object.keys(selectionsByWorktree)) {
      if (matchesWorktreeId(worktreeId)) {
        delete selectionsByWorktree[worktreeId]
      }
    }
    if (Object.keys(selectionsByWorktree).length === 0) {
      delete owner[repoLifecycleOperationsContext].runtime.state
        .mobileClientTabSelectionsByDeviceId?.[clientNavigationId]
    }
  }
}
