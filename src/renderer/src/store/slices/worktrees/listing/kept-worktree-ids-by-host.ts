import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState, AppStoreSet } from '../../../types'

type KeptWorktrees = Pick<DetectedWorktreeListResult, 'keptWorktreeIds' | 'keptWorktreeIdsByHost'>

/** It may exist, but nothing can be opened, saved or shown there until it is listed again. Without `hostId`, on any host. */
export function isKeptWorktree(
  state: Pick<AppState, 'detectedWorktreesByRepo'>,
  worktreeId: string,
  hostId?: ExecutionHostId
): boolean {
  const listing = selectDetectedWorktreesByRepo(state)[getRepoIdFromWorktreeId(worktreeId)]
  const kept = hostId ? listing?.keptWorktreeIdsByHost?.[hostId] : listing?.keptWorktreeIds
  return kept?.includes(worktreeId) === true
}

/** The kept ids of all hosts, after `hostId` now names `ids`. */
export function replaceKeptWorktreeIdsOfHost(
  current: KeptWorktrees | undefined,
  hostId: ExecutionHostId,
  ids: readonly string[] | null | undefined
): KeptWorktrees {
  const byHost = { ...current?.keptWorktreeIdsByHost }
  if (ids && ids.length > 0) {
    byHost[hostId] = [...ids]
  } else {
    delete byHost[hostId]
  }
  const all = [...new Set(Object.values(byHost).flatMap((hostIds) => hostIds ?? []))]
  return all.length > 0
    ? { keptWorktreeIds: all, keptWorktreeIdsByHost: byHost }
    : { keptWorktreeIds: undefined, keptWorktreeIdsByHost: undefined }
}

/** Nothing opens or saves in a kept worktree, so its project's next workspace takes over; tabs and terminals stay. */
export function leaveKeptActiveWorktree(
  set: AppStoreSet,
  state: AppState,
  hostId: ExecutionHostId,
  listing: DetectedWorktreeListResult
): void {
  const id = state.activeWorktreeId
  if (!id || !listing.authoritative || !listing.keptWorktreeIds?.includes(id)) {
    return
  }
  const selectedHostId = state.activeWorkspaceExecutionHostId
  // Another host can list the same id.
  const isOnAnotherHost = selectedHostId
    ? selectedHostId !== hostId
    : selectWorktreesByRepo(state)[listing.repoId]?.some((worktree) => worktree.id === id)
  if (!isOnAnotherHost) {
    runAsAutomaticDeselection(() =>
      set({
        activeWorktreeId: null,
        activeWorkspaceKey: null,
        activeWorkspaceExecutionHostId: null
      })
    )
  }
}
