import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { hasLiveRepoCatalogApplied } from '../../../repos/saved-host-catalog-rows'
import { worktreeListingRefusal } from './detected-worktree-refresh-admission'
import { findStaleWorkspaceIds } from './stale-workspace-ids'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'
import type { WorktreeRefreshResult } from './worktree-refresh-result'
import { strandMissingWorkspaceTexts } from '../teardown/missing-workspace-unsaved-texts'
import { flushPurgedWorkspaceEdits } from '../teardown/removed-workspace-unsaved-files'
import type { AppStoreGet, AppStoreSet } from '../../../types'

/** Null while a restored project's host has not listed live, so its absence means nothing yet. */
function repoIdsTheirHostsStoppedListing(
  get: AppStoreGet,
  coveredOwners: ReadonlySet<string>
): ReadonlySet<string> | null {
  const unlistedRepoIds = new Set<string>()
  for (const [key, hostId] of Object.entries(
    get().restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  )) {
    const scope = parseWorkspaceKey(key)
    if (scope?.type === 'folder') {
      continue
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : key
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    if (coveredOwners.has(worktreeCatalogVersionKey(repoId, hostId))) {
      continue
    }
    if (!hasLiveRepoCatalogApplied(get, hostId)) {
      return null
    }
    // Why skip, not abort: no listing will ever cover a project its host stopped listing. Its state stays; the list may be a teammate's.
    unlistedRepoIds.add(repoId)
  }
  return unlistedRepoIds
}

export function purgeHydratedWorktrees(
  set: AppStoreSet,
  get: AppStoreGet,
  results: readonly WorktreeRefreshResult[]
): void {
  const state = get()
  if (
    state.workspaceSessionReady === false ||
    state.hydrationSucceeded === false ||
    results.length === 0
  ) {
    return
  }
  const coveredOwners = new Set<string>()
  const keptIds = new Set<string>()
  let hasAnyDetectedWorktree = false
  for (const { repoId, hostId, refresh } of results) {
    if (
      !refresh?.result.authoritative ||
      worktreeListingRefusal(state, refresh, repoId, hostId, false) !== null
    ) {
      return
    }
    coveredOwners.add(worktreeCatalogVersionKey(repoId, hostId))
    hasAnyDetectedWorktree ||= refresh.result.worktrees.length > 0
    refresh.result.keptWorktreeIds?.forEach((id) => keptIds.add(id))
  }
  if (
    !hasAnyDetectedWorktree ||
    state.repos.some(
      (repo) => !coveredOwners.has(worktreeCatalogVersionKey(repo.id, getRepoExecutionHostId(repo)))
    )
  ) {
    return
  }
  const unlistedRepoIds = repoIdsTheirHostsStoppedListing(get, coveredOwners)
  if (!unlistedRepoIds) {
    return
  }
  const stale = findStaleWorkspaceIds(state, { coveredOwners, keptIds, unlistedRepoIds })
  if (stale.length > 0) {
    console.warn(
      `[worktree-purge] ${state.hasHydratedWorktreePurge ? 'post-listing' : 'hydration-time'} purge removing stale state for ${stale.length} worktree(s):`,
      stale
    )
    flushPurgedWorkspaceEdits(
      get(),
      stale.map((id) => ({ id }))
    )
    set((s) => strandMissingWorkspaceTexts(s, stale))
    runAsAutomaticDeselection(() => get().purgeWorktreeTerminalState(stale))
  }
  if (!state.hasHydratedWorktreePurge) {
    set({ hasHydratedWorktreePurge: true })
  }
}
