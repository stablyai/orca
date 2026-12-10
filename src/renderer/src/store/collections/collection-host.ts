import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { assignCollectionMembership } from '../../../../shared/collections'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'

type OwnerState = Parameters<typeof runtimeTargetForWorkspaceOwner>[0]

/** Collections live in one host's catalog, which drops ids it doesn't know: only worktrees that
 *  host persists can join. Until the catalog has loaded (null) nothing is hidden. */
export function canJoinCollections(
  state: OwnerState,
  collectionsHostId: ExecutionHostId | null,
  worktree: Pick<Worktree, 'id' | 'hostId'>
): boolean {
  if (collectionsHostId === null) {
    return true
  }
  // Why: the same resolver and host the membership write routes by, so gate and write agree.
  const owner = runtimeTargetForWorkspaceOwner(state, {
    workspaceId: worktree.id,
    hostId: worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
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

type CollectionDropWrite = {
  worktreeId: string
  updates: { collectionIds: string[] }
  executionHostId: ExecutionHostId
  displayName: string
}

/** Header-drop writes: worktrees only (folder workspaces never join), skipping members and rows
 *  another host owns, each addressed to its own host. */
export function collectionDropWrites(
  rows: readonly Worktree[],
  collectionId: string,
  canJoin: (worktree: Worktree) => boolean
): CollectionDropWrite[] {
  return rows
    .filter(
      (row) =>
        parseWorkspaceKey(row.id)?.type !== 'folder' &&
        !row.collectionIds?.includes(collectionId) &&
        canJoin(row)
    )
    .map((row) => ({
      worktreeId: row.id,
      updates: {
        collectionIds: assignCollectionMembership(row.collectionIds, collectionId, {
          exclusive: !row.isMainWorktree
        })
      },
      executionHostId: row.hostId ?? LOCAL_EXECUTION_HOST_ID,
      displayName: row.displayName
    }))
}
