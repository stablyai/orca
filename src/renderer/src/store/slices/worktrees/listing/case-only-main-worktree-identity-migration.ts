import type { AppState } from '../../../types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import { worktreeListingRefusal } from './detected-worktree-refresh-admission'
import type { FencedWorktreeMergeArgs } from './worktree-slice-types'
import { worktreeHostMatchOptions, worktreeMatchesHost } from './worktree-host-ownership'

export type CaseOnlyMainWorktreeIdentityRename = {
  oldWorktreeId: string
  newWorktreeId: string
  newPath: string
}

export function remapCaseOnlyIdentityWorktrees<T extends Worktree>(
  worktrees: readonly T[] | undefined,
  renames: readonly CaseOnlyMainWorktreeIdentityRename[],
  matchesRefreshHost: (worktree: Worktree) => boolean
): readonly T[] | undefined {
  if (!worktrees || renames.length === 0) {
    return worktrees
  }
  const renameByOldId = new Map(renames.map((rename) => [rename.oldWorktreeId, rename]))
  let changed = false
  const remapped = worktrees.map((worktree) => {
    if (!matchesRefreshHost(worktree)) {
      return worktree
    }
    const rename = renameByOldId.get(worktree.id)
    if (!rename) {
      return worktree
    }
    changed = true
    return { ...worktree, id: rename.newWorktreeId, path: rename.newPath }
  })
  return changed ? remapped : worktrees
}

export function caseOnlyMainWorktreeIdentityRenames(
  current: readonly Worktree[] | undefined,
  refreshed: readonly Worktree[],
  matchesRefreshHost: (worktree: Worktree) => boolean
): CaseOnlyMainWorktreeIdentityRename[] {
  const previousMainWorktrees = new Map(
    (current ?? [])
      .filter((worktree) => worktree.isMainWorktree && matchesRefreshHost(worktree))
      .map((worktree) => [worktree.id, worktree])
  )
  const refreshedMainWorktrees = refreshed.filter(
    (worktree) => worktree.isMainWorktree && matchesRefreshHost(worktree)
  )
  const renames: CaseOnlyMainWorktreeIdentityRename[] = []

  for (const previous of previousMainWorktrees.values()) {
    const matching = refreshedMainWorktrees.filter(
      (worktree) =>
        worktree.repoId === previous.repoId &&
        worktree.id !== previous.id &&
        worktree.path !== previous.path &&
        worktree.path.toLowerCase() === previous.path.toLowerCase()
    )
    if (matching.length !== 1) {
      continue
    }
    const next = matching[0]
    if (!next) {
      continue
    }
    const priorMatches = [...previousMainWorktrees.values()].filter(
      (worktree) =>
        worktree.repoId === next.repoId && worktree.path.toLowerCase() === next.path.toLowerCase()
    )
    if (priorMatches.length === 1) {
      renames.push({ oldWorktreeId: previous.id, newWorktreeId: next.id, newPath: next.path })
    }
  }
  return renames
}

export function migrateCaseOnlyMainWorktreeIdentityBeforePurge(
  state: AppState,
  args: FencedWorktreeMergeArgs
): CaseOnlyMainWorktreeIdentityRename[] {
  const refusal = worktreeListingRefusal(
    state,
    args.refresh,
    args.repoId,
    args.hostId,
    args.ownerWasMissingAtStart &&
      (!args.refresh.directSshAuthority || state.repos === args.missingDirectSshOwnerReposSnapshot)
  )
  if (refusal || !args.refresh.result.authoritative || args.refresh.result.source !== 'git') {
    return []
  }

  const matchOptions = worktreeHostMatchOptions(state, args.repoId, args.hostId)
  const previous = [
    ...(selectWorktreesByRepo(state)?.[args.repoId] ?? []),
    ...(selectDetectedWorktreesByRepo(state)?.[args.repoId]?.worktrees ?? [])
  ]
  const renames = caseOnlyMainWorktreeIdentityRenames(
    previous,
    args.refresh.result.worktrees,
    (worktree) => worktreeMatchesHost(worktree, args.hostId, matchOptions)
  )
  for (const rename of renames) {
    state.migrateWorktreeIdentity(rename.oldWorktreeId, rename.newWorktreeId)
  }
  return renames
}
