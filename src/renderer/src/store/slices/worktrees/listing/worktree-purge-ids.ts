import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '../../../types'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import {
  getRepoIdFromWorktreeId,
  repoCatalogCoversWorktree
} from '../../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import { worktreeHostMatchOptions, worktreeMatchesHost } from './worktree-host-ownership'

export function getHydratedSessionWorktreeIdsForRepo(state: AppState, repoId: string): string[] {
  return Object.keys(state.tabsByWorktree).filter((id) => getRepoIdFromWorktreeId(id) === repoId)
}

export function getKnownWorktreeIdsForPurge(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId
): string[] {
  const detected = selectDetectedWorktreesByRepo(state)[repoId]
  const knownIds = new Set<string>()
  const matchOptions = worktreeHostMatchOptions(state, repoId, hostId)
  if (detected?.authoritative === true) {
    for (const worktree of detected.worktrees) {
      if (worktreeMatchesHost(worktree, hostId, matchOptions)) {
        knownIds.add(worktree.id)
      }
    }
  } else {
    for (const worktree of selectWorktreesByRepo(state)[repoId] ?? []) {
      if (worktreeMatchesHost(worktree, hostId, matchOptions)) {
        knownIds.add(worktree.id)
      }
    }
  }
  if (!state.hasHydratedWorktreePurge && matchOptions.unhostedWorktreesMatchHost === true) {
    // Why (#1158): hydration can preserve tab keys before worktree metadata exists; the first authoritative scan must still reap deleted session-only keys.
    for (const id of getHydratedSessionWorktreeIdsForRepo(state, repoId)) {
      knownIds.add(id)
    }
  }
  const repo = findIndexedRepoOwnerForHost(state.repos, repoId, hostId)
  return repo && isFolderRepo(repo)
    ? [...knownIds].filter((id) => repoCatalogCoversWorktree(repo, id))
    : [...knownIds]
}

export function getRemovedWorktreeIdsAfterAuthoritativeScan(
  state: AppState,
  repoId: string,
  detected: DetectedWorktreeListResult,
  hostId: ExecutionHostId
): string[] {
  if (!detected.authoritative) {
    return []
  }
  const detectedIds = new Set<string>()
  for (const worktree of detected.worktrees) {
    detectedIds.add(worktree.id)
  }
  const knownIds = new Set(getKnownWorktreeIdsForPurge(state, repoId, hostId))
  const repo = findIndexedRepoOwnerForHost(state.repos, repoId, hostId)
  if (
    detected.source === 'git' &&
    parseExecutionHostId(hostId)?.kind === 'runtime' &&
    repo &&
    !isFolderRepo(repo)
  ) {
    // A removed remote worktree can survive exclusively in the restored session.
    for (const [key, owner] of ownWorkspaceEntries(
      state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
    )) {
      const scope = parseWorkspaceKey(key)
      const id = scope?.type === 'worktree' ? scope.worktreeId : key
      if (owner === hostId && scope?.type !== 'folder' && getRepoIdFromWorktreeId(id) === repoId) {
        knownIds.add(id)
      }
    }
  }
  return [...knownIds].filter((id) => !detectedIds.has(id))
}
