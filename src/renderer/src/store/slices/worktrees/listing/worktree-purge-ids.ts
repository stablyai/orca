import type { AppState } from '../../../types'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import {
  getRepoIdFromWorktreeId,
  repoCatalogCoversWorktree
} from '../../../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { localDirectoryExactKey } from '../../../../../../shared/worktree/local-directory-identity'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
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
  let detectedLocalKeys: Set<string> | null = null
  const matchesLocalAlias = (id: string): boolean => {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    const platform = getRendererAppPlatform()
    if (!detectedLocalKeys) {
      detectedLocalKeys = new Set<string>()
      for (const worktree of detected.worktrees) {
        detectedLocalKeys.add(localDirectoryExactKey(worktree.id, platform))
      }
    }
    return detectedLocalKeys.has(localDirectoryExactKey(id, platform))
  }
  return getKnownWorktreeIdsForPurge(state, repoId, hostId).filter(
    (id) => !detectedIds.has(id) && !matchesLocalAlias(id)
  )
}
