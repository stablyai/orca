import type { WorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { rebuildRepoBackedProjectState } from './profile-project-state-file'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { dropLocalTasksOfProjects } from '../../persistence/tracking-repos/local-task-project-changes'
import {
  removeRepoFromHostWorkspaceSessions,
  removeRepoFromWorkspaceSession
} from './profile-project-session-state'
import {
  isRepoWorktreeId,
  ownerKeyBelongsToRepo,
  removeRepoWorktreeRecord
} from './profile-project-worktree-identity'

export function removeSourceRepo(state: PersistedState, repoId: string): PersistedState {
  const next: PersistedState = {
    ...state,
    repos: state.repos.filter((repo) => repo.id !== repoId),
    sparsePresetsByRepo: { ...state.sparsePresetsByRepo },
    retiredWorktreeNamesByRepo: { ...state.retiredWorktreeNamesByRepo },
    worktreeMeta: { ...state.worktreeMeta },
    worktreeLineageById: { ...state.worktreeLineageById },
    workspaceLineageByChildKey: { ...state.workspaceLineageByChildKey },
    workspaceSession: removeRepoFromWorkspaceSession(state.workspaceSession, repoId),
    workspaceSessionsByHostId: removeRepoFromHostWorkspaceSessions(
      state.workspaceSessionsByHostId,
      repoId
    ),
    ui: {
      ...state.ui,
      lastActiveRepoId: state.ui.lastActiveRepoId === repoId ? null : state.ui.lastActiveRepoId,
      lastActiveWorktreeId:
        state.ui.lastActiveWorktreeId && isRepoWorktreeId(repoId, state.ui.lastActiveWorktreeId)
          ? null
          : state.ui.lastActiveWorktreeId,
      filterRepoIds: state.ui.filterRepoIds?.filter((id) => id !== repoId) ?? [],
      explorerDisplayRootByWorktree: removeRepoWorktreeRecord(
        state.ui.explorerDisplayRootByWorktree,
        repoId
      ),
      showDotfilesByWorktree: removeRepoWorktreeRecord(state.ui.showDotfilesByWorktree, repoId),
      notificationsMutedByWorktree: removeRepoWorktreeRecord(
        state.ui.notificationsMutedByWorktree,
        repoId
      )
    }
  }
  delete next.sparsePresetsByRepo[repoId]
  delete next.retiredWorktreeNamesByRepo?.[repoId]
  removeRepoWorktreeMetadata(next, repoId)
  const rebuilt = rebuildRepoBackedProjectState(next)
  const remaining = new Set(rebuilt.projects.map((project) => project.id))
  const removed = state.projects.map((project) => project.id).filter((id) => !remaining.has(id))
  return {
    ...rebuilt,
    localTasksByProject: dropLocalTasksOfProjects(rebuilt.localTasksByProject, removed)
  }
}

function removeRepoWorktreeMetadata(state: PersistedState, repoId: string): void {
  for (const key of Object.keys(state.worktreeMeta)) {
    if (isRepoWorktreeId(repoId, key)) {
      delete state.worktreeMeta[key]
    }
  }
  for (const [key, lineage] of Object.entries(state.worktreeLineageById)) {
    if (isRepoWorktreeId(repoId, key) || isRepoWorktreeId(repoId, lineage.parentWorktreeId)) {
      delete state.worktreeLineageById[key]
    }
  }
  for (const [key, lineage] of Object.entries(state.workspaceLineageByChildKey)) {
    if (
      ownerKeyBelongsToRepo(key, repoId) ||
      ownerKeyBelongsToRepo(lineage.parentWorkspaceKey, repoId)
    ) {
      delete state.workspaceLineageByChildKey[key as WorkspaceKey]
    }
  }
}
