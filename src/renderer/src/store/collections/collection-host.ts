import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { assignCollectionMembership } from '../../../../shared/collections'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'

type OwnerState = Parameters<typeof runtimeTargetForWorkspaceOwner>[0]

/** Names the row's host when it has one; a hostless row is left to the owner resolver, which
 *  reads its repo and refuses an ambiguous twin rather than guessing this app. */
export function hostOptionFor(
  worktree: Pick<Worktree, 'hostId'>
): { executionHostId: ExecutionHostId } | undefined {
  return worktree.hostId ? { executionHostId: worktree.hostId } : undefined
}

/** A hostless row whose id another row also publishes: its owner can't be named (the resolver
 *  would borrow the active copy's host), so it is skipped, not guessed, as main's pin does. */
export function isHostlessTwin(
  state: OwnerState,
  worktree: Pick<Worktree, 'id' | 'hostId'>
): boolean {
  if (worktree.hostId) {
    return false
  }
  let copies = 0
  for (const rows of Object.values(selectWorktreesByRepo(state) ?? {})) {
    copies += rows.filter((row) => row.id === worktree.id).length
  }
  return copies > 1
}

/** Collections live in one host's catalog, which drops ids it doesn't know: only worktrees that
 *  host persists can join. Until the catalog has loaded (null) nothing is hidden. */
export function canJoinCollections(
  state: OwnerState,
  collectionsHostId: ExecutionHostId | null,
  worktree: Pick<Worktree, 'id' | 'hostId'>
): boolean {
  if (isHostlessTwin(state, worktree)) {
    return false
  }
  if (collectionsHostId === null) {
    return true
  }
  // Why: the same resolver and host the membership write routes by, so gate and write agree.
  const owner = runtimeTargetForWorkspaceOwner(state, {
    workspaceId: worktree.id,
    ...(worktree.hostId ? { hostId: worktree.hostId } : {})
  })
  return owner !== null && getRuntimeTargetHostId(owner) === collectionsHostId
}

/** Whether a worktree started in `repo` lands on the host that keeps the collections. */
export function canCreateInCollections(
  collectionsHostId: ExecutionHostId | null,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): boolean {
  if (collectionsHostId === null) {
    return true
  }
  const owner = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))
  return owner !== null && getRuntimeTargetHostId(owner) === collectionsHostId
}

export type CollectionMembershipWrite = {
  worktreeId: string
  updates: { collectionIds: string[] }
  hostOption: { executionHostId: ExecutionHostId } | undefined
  displayName: string
}

/** Files `row` into a collection, addressed to its own host: a feature worktree moves (one
 *  workstream), only the primary checkout sits in many. */
export function collectionMembershipWrite(
  row: Pick<Worktree, 'id' | 'hostId' | 'displayName' | 'collectionIds' | 'isMainWorktree'>,
  collectionId: string
): CollectionMembershipWrite {
  return {
    worktreeId: row.id,
    updates: {
      collectionIds: assignCollectionMembership(row.collectionIds, collectionId, {
        exclusive: !row.isMainWorktree
      })
    },
    hostOption: hostOptionFor(row),
    displayName: row.displayName
  }
}

/** Header-drop writes: worktrees only (folder workspaces never join), skipping members and rows
 *  another host owns. */
export function collectionDropWrites(
  rows: readonly Worktree[],
  collectionId: string,
  canJoin: (worktree: Worktree) => boolean
): CollectionMembershipWrite[] {
  return rows
    .filter(
      (row) =>
        parseWorkspaceKey(row.id)?.type !== 'folder' &&
        !row.collectionIds?.includes(collectionId) &&
        canJoin(row)
    )
    .map((row) => collectionMembershipWrite(row, collectionId))
}
