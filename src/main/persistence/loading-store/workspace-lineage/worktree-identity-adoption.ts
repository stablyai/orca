import {
  type HostWorktreeTarget,
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import {
  hasWorktreeIdentityMigrationCollision,
  worktreeIdentityMigrationTouchesOtherHostSessions
} from '../../tracking-repos/worktree-identity-migration'
import { isIdentityStampWorktreeMeta } from '../worktree-metadata/worktree-meta-write-normalization'
import type { StoreRuntimeState } from '../store-runtime-state'
import { type MetadataLineageOperations, ownsRawIdBucket } from './metadata-lineage-operations'

import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import { hostWorktreeTargetForRepo } from '../../host-qualified-worktree-meta'
import { findExtraFolderWorkspaceIds } from '../../../workspaces/catalog/folder-workspace-meta-presence'

const worktreeIdentityAdoptionContext = Symbol('WorktreeIdentityAdoption')
type WorktreeIdentityAdoptionContext = {
  runtime: Pick<StoreRuntimeState, 'state'>
  metadata: MetadataLineageOperations
}

/** Moves a worktree's saved state to another id of the same checkout, never over saved state. */
export class WorktreeIdentityAdoption {
  readonly [worktreeIdentityAdoptionContext]: WorktreeIdentityAdoptionContext

  constructor(runtime: Pick<StoreRuntimeState, 'state'>, metadata: MetadataLineageOperations) {
    this[worktreeIdentityAdoptionContext] = { runtime, metadata }
  }

  /** migrateWorktreeIdentity onto an id holding at most an empty scan stamp; returns false,
   *  changing nothing, when the move would overwrite saved state or split another host's. */
  adoptWorktreeIdentity(target: HostWorktreeTarget, newWorktreeId: string): boolean {
    const move = planWorktreeIdentityAdoption(
      this[worktreeIdentityAdoptionContext],
      target,
      newWorktreeId
    )
    if (!move) {
      return false
    }
    move()
    return true
  }
}

export function relocateFolderWorkspaceIdentities(
  context: WorktreeIdentityAdoptionContext,
  repo: Repo,
  path: string
): { oldId: string; newId: string }[] {
  const oldRoot = getRepoMainWorktreeId(repo)
  const newRoot = getRepoMainWorktreeId({ id: repo.id, path })
  const meta = context.metadata.getAllWorktreeMetaForHost('local', repo.id)
  const oldIds = new Set([oldRoot, ...findExtraFolderWorkspaceIds(repo, meta)])
  const moves = [...oldIds].map((oldId) => {
    const newId = newRoot + oldId.slice(oldRoot.length)
    const move = planWorktreeIdentityAdoption(
      context,
      hostWorktreeTargetForRepo(oldId, repo),
      newId
    )
    if (!move || oldIds.has(newId)) {
      throw new Error(`Cannot move the workspace without overwriting saved state: ${newId}`)
    }
    return { oldId, newId, move }
  })
  for (const { move } of moves) {
    move()
  }
  return moves.map(({ oldId, newId }) => ({ oldId, newId }))
}

function planWorktreeIdentityAdoption(
  { runtime, metadata }: WorktreeIdentityAdoptionContext,
  target: HostWorktreeTarget,
  newWorktreeId: string
): (() => void) | null {
  const { state } = runtime
  const destination = hostWorktreeTarget({ id: newWorktreeId, hostId: target.hostId })
  const destinationAlias = composeWorktreeHostIdentity(target.hostId, newWorktreeId)
  const stampKeys = state.worktreeIdentityAliases?.[destinationAlias] ?? []
  const destinationMeta = [
    state.worktreeMeta[newWorktreeId],
    ...stampKeys.map((identityKey) => state.worktreeMetaByIdentity?.[identityKey])
  ]
  if (
    target.id === newWorktreeId ||
    !ownsRawIdBucket(state, target) ||
    !ownsRawIdBucket(state, destination) ||
    destinationMeta.some((meta) => meta && !isIdentityStampWorktreeMeta(meta)) ||
    hasWorktreeIdentityMigrationCollision(state, target.id, newWorktreeId) ||
    worktreeIdentityMigrationTouchesOtherHostSessions(
      state,
      target.id,
      newWorktreeId,
      target.hostId
    )
  ) {
    return null
  }
  return () => {
    // Drop only this locator's stamps: a full unreferenced-meta prune per move is quadratic in a batch.
    delete state.worktreeMeta[newWorktreeId]
    delete state.worktreeIdentityAliases?.[destinationAlias]
    for (const identityKey of stampKeys) {
      delete state.worktreeMetaByIdentity?.[identityKey]
    }
    metadata.migrateWorktreeIdentity(target, newWorktreeId)
  }
}
