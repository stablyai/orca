import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { REMOVE_PROJECT_DOMAINS, REPO_CATALOG_DOMAINS } from '../../profile-save-domains'
import type {
  ProjectHostSetup,
  ProjectHostSetupUpdateArgs
} from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RepoHostTarget } from '../../../../shared/repository/repo-host-identity'
import {
  removeRepoFromHostWorkspaceSessions,
  removeRepoFromWorkspaceSession
} from '../../../orca-profiles/project-transfer/profile-project-session-state'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { applyProjectHostSetupCompatibilityState } from '../../tracking-repos/project-host-compatibility'
import { RepoOrderPersistenceOperations } from '../../tracking-repos/repo-order-operations'
import { pruneWorktreeStateForRepo as pruneWorktreeStateForRepoOperation } from '../../tracking-repos/repo-worktree-pruning'
import { collectDeregisteredRepoIds } from '../../tracking-repos/deregistered-repo-residue'
import { retireLocalWorktreeMetadataPruneStateForRepo } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { releaseWslStoppedWorktreeRescan } from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import { hydrateRepo as hydrateRepoOperation } from '../../tracking-repos/repo-hydration'
import { RepoUpdatePersistenceOperations } from '../../tracking-repos/repo-update-operations'
import { ProjectHostSetupPersistenceOperations } from '../../tracking-repos/project-host-setup-update'
import {
  bumpLocalWorktreeScanGeneration,
  retireLocalWorktreeScanGeneration
} from '../../../workspaces/catalog/local-worktree-scan-generation'

import type { StoreRuntimeState } from '../store-runtime-state'

import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import { pruneDeregisteredRepoUiResidue } from './repo-lifecycle-ui-residue'
import { isRecordedWslMovedRepo } from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { isWslMoveProjectSessionFrozen } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { dropOrcadTerminalRestoreHintsForWorktrees } from '../../migrating-orcad-catalog/terminal-history/orcad-terminal-restore-hint-store'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  applyNewWindowsDriveProjectDefault,
  withoutWslRuntimeRetiredNotices
} from '../../../wsl/filesystem/wsl-drive-project-new-default'
import { trackNewDriveProjectPin } from '../../../wsl/filesystem/wsl-drive-project-pending-pin'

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
  return isWslMoveProjectSessionFrozen({ repoId }) || isRecordedWslMovedRepo(repoId)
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

type RepoLifecycleOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'gitUsernameCache'
  | 'projectHostSetupOperations'
  | 'repoOrderOperations'
  | 'repoUpdateOperations'
  | 'state'
  | 'orcadTerminalRestoreHints'
  | 'settingsChangeListeners'
>

const repoLifecycleOperationsContext = Symbol('RepoLifecycleOperations')
type RepoLifecycleOperationsContext = {
  runtime: RepoLifecycleOperationsRuntime
  scheduling: WriteSchedulingOperations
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

  reorderRepos(orderedIds: string[]): boolean {
    return getRepoOrderOperations(this).reorderRepos(orderedIds)
  }

  reorderReposForHost(orderedIds: string[], hostId: ExecutionHostId): boolean {
    return getRepoOrderOperations(this).reorderReposForHost(orderedIds, hostId)
  }

  /** `hostScoped` limits metadata and session pruning to the target host, sparing same-ID records on other hosts. */
  removeProjectForHost(target: RepoHostTarget, options?: { hostScoped?: boolean }): void {
    const id = target.id
    const context = this[repoLifecycleOperationsContext]
    const hostId = getRepoExecutionHostId(target)
    const repoRemoved = this[repoLifecycleOperationsContext].runtime.state.repos.some(
      (repo) => repo.id === id && getRepoExecutionHostId(repo) === hostId
    )
    this[repoLifecycleOperationsContext].runtime.state.repos = this[
      repoLifecycleOperationsContext
    ].runtime.state.repos.filter((r) => !(r.id === id && getRepoExecutionHostId(r) === hostId))
    if (repoRemoved) {
      bumpLocalWorktreeScanGeneration(id)
    }
    const idStillPresent = this[repoLifecycleOperationsContext].runtime.state.repos.some(
      (r) => r.id === id
    )
    if (!idStillPresent) {
      const notice = withoutWslRuntimeRetiredNotices(context.runtime.state.settings, [id])
      if (notice) {
        saveSettingsChange(context, notice, ['settings'])
      }
      retireLocalWorktreeScanGeneration(id)
      releaseWslStoppedWorktreeRescan(id)
      dropRepoRestoreHints(this, id)
      delete this[repoLifecycleOperationsContext].runtime.state.sparsePresetsByRepo[id]
      delete this[repoLifecycleOperationsContext].runtime.state.retiredWorktreeNamesByRepo?.[id]
    }
    syncProjectHostSetupCompatibilityState(this)
    // Paired repos may be absent locally while same-ID rows remain on another host; prune only this host.
    const pairedHost = parseExecutionHostId(hostId)?.kind === 'runtime'
    // hostScoped spares same-ID records on other hosts, like a paired host's removal.
    const scopeToHost = pairedHost || options?.hostScoped === true
    pruneWorktreeStateForRepo(this, id, idStillPresent || scopeToHost ? hostId : null)
    // The legacy local session belongs to the local host alone.
    const clearsLocalSession = !pairedHost && (!scopeToHost || hostId === LOCAL_EXECUTION_HOST_ID)
    if (!idStillPresent && clearsLocalSession) {
      this[repoLifecycleOperationsContext].runtime.state.workspaceSession = removeLocalRepoSession(
        this[repoLifecycleOperationsContext].runtime.state.workspaceSession,
        id
      )
    }
    if (!idStillPresent && !scopeToHost) {
      this[repoLifecycleOperationsContext].runtime.state.workspaceSessionsByHostId =
        removeRepoFromHostWorkspaceSessions(
          this[repoLifecycleOperationsContext].runtime.state.workspaceSessionsByHostId,
          id
        )
    } else if (scopeToHost) {
      const session =
        this[repoLifecycleOperationsContext].runtime.state.workspaceSessionsByHostId?.[hostId]
      if (session) {
        this[repoLifecycleOperationsContext].runtime.state.workspaceSessionsByHostId = {
          ...this[repoLifecycleOperationsContext].runtime.state.workspaceSessionsByHostId,
          [hostId]: removeRepoFromWorkspaceSession(session, id)
        }
      }
    }
    scheduleSave(this[repoLifecycleOperationsContext].scheduling, REMOVE_PROJECT_DOMAINS)
  }

  /** Sweep unregistered local repos at load; unpaired remote absence cannot prove deletion. */
  sweepDeregisteredRepoResidue(): string[] {
    const state = this[repoLifecycleOperationsContext].runtime.state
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

export function getRepoOrderOperations(
  owner: RepoLifecycleOperations
): RepoOrderPersistenceOperations {
  owner[repoLifecycleOperationsContext].runtime.repoOrderOperations ??=
    new RepoOrderPersistenceOperations({
      state: owner[repoLifecycleOperationsContext].runtime.state,
      syncProjectHostSetupCompatibilityState: () => syncProjectHostSetupCompatibilityState(owner),
      scheduleSave: () =>
        scheduleSave(owner[repoLifecycleOperationsContext].scheduling, REPO_CATALOG_DOMAINS)
    })
  return owner[repoLifecycleOperationsContext].runtime.repoOrderOperations
}

export function pruneWorktreeStateForRepo(
  owner: RepoLifecycleOperations,
  id: string,
  hostId: ExecutionHostId | null
): void {
  pruneWorktreeStateForRepoOperation(
    owner[repoLifecycleOperationsContext].runtime.state,
    id,
    hostId,
    (matchesWorktreeId) => pruneMobileClientTabSelections(owner, matchesWorktreeId)
  )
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

export function getRepoUpdateOperations(
  owner: RepoLifecycleOperations
): RepoUpdatePersistenceOperations {
  owner[repoLifecycleOperationsContext].runtime.repoUpdateOperations ??=
    new RepoUpdatePersistenceOperations({
      state: owner[repoLifecycleOperationsContext].runtime.state,
      bumpLocalWorktreeScanGeneration,
      syncProjectHostSetupCompatibilityState: () => syncProjectHostSetupCompatibilityState(owner),
      scheduleSave: () =>
        scheduleSave(owner[repoLifecycleOperationsContext].scheduling, REPO_CATALOG_DOMAINS),
      hydrateRepo: (repo) => hydrateRepo(owner, repo)
    })
  return owner[repoLifecycleOperationsContext].runtime.repoUpdateOperations
}

export function syncProjectHostSetupCompatibilityState(owner: RepoLifecycleOperations): void {
  const state = owner[repoLifecycleOperationsContext].runtime.state
  applyProjectHostSetupCompatibilityState(state, state.repos)
}

export function getProjectHostSetupOperations(
  owner: RepoLifecycleOperations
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
  owner: RepoLifecycleOperations,
  setup: ProjectHostSetup,
  repo: Repo,
  updates: ProjectHostSetupUpdateArgs['updates']
): { setup: ProjectHostSetup; repo: Repo } | null {
  return getProjectHostSetupOperations(owner).updateRepoBackedProjectHostSetup(setup, repo, updates)
}

export function updateIndependentProjectHostSetup(
  owner: RepoLifecycleOperations,
  setup: ProjectHostSetup,
  updates: ProjectHostSetupUpdateArgs['updates']
): ProjectHostSetup {
  return getProjectHostSetupOperations(owner).updateIndependentProjectHostSetup(setup, updates)
}

export function hydrateRepo(owner: RepoLifecycleOperations, repo: Repo): Repo {
  return hydrateRepoOperation(repo, owner[repoLifecycleOperationsContext].runtime.gitUsernameCache)
}
