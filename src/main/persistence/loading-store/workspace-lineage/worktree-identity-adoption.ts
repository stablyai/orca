import { invalidateWorktreeMetaStructureIndex } from '../worktree-metadata/worktree-meta-structure-index'
import {
  type HostWorktreeTarget,
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import {
  hasWorktreeIdentityMigrationCollision,
  worktreeIdentityMigrationTouchesOtherHostSessions
} from '../../tracking-repos/worktree-identity-migration'
import { keepDestinationLineage } from '../../tracking-repos/worktree-identity-session-merge'
import { isIdentityStampWorktreeMeta } from '../worktree-metadata/worktree-meta-write-normalization'
import type { StoreRuntimeState } from '../store-runtime-state'
import { type MetadataLineageOperations, ownsRawIdBucket } from './metadata-lineage-operations'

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
   *  changing nothing, when the move would overwrite saved state or split another host's.
   *  `replaceDestinationMeta` lets the move replace the destination's metadata row only; the caller
   *  has read that row and re-applies what it keeps. `mergeDestination` (only for two spellings of
   *  one checkout) also folds the destination's sessions in and keeps its lineage, not refusing. */
  adoptWorktreeIdentity(
    target: HostWorktreeTarget,
    newWorktreeId: string,
    options: {
      replaceDestinationMeta?: boolean
      mergeDestination?: boolean
      /** Names the check that refused, for callers that log a one-time migration. */
      onRefused?: (reason: string) => void
    } = {}
  ): boolean {
    const { runtime, metadata } = this[worktreeIdentityAdoptionContext]
    const state = runtime.state
    const destination = hostWorktreeTarget({ id: newWorktreeId, hostId: target.hostId })
    const destinationAlias = composeWorktreeHostIdentity(target.hostId, newWorktreeId)
    const stampKeys = state.worktreeIdentityAliases?.[destinationAlias] ?? []
    const destinationMeta = [
      state.worktreeMeta[newWorktreeId],
      ...stampKeys.map((identityKey) => state.worktreeMetaByIdentity?.[identityKey])
    ]
    const refusal =
      target.id === newWorktreeId
        ? 'same id'
        : !ownsRawIdBucket(state, target)
          ? `source row belongs to host ${state.worktreeMeta[target.id]?.hostId}`
          : !ownsRawIdBucket(state, destination)
            ? `destination row belongs to host ${state.worktreeMeta[newWorktreeId]?.hostId}`
            : !options.replaceDestinationMeta &&
                !options.mergeDestination &&
                destinationMeta.some((meta) => meta && !isIdentityStampWorktreeMeta(meta))
              ? 'destination has saved metadata'
              : !options.mergeDestination &&
                  hasWorktreeIdentityMigrationCollision(state, target.id, newWorktreeId)
                ? 'destination has sessions or lineage'
                : worktreeIdentityMigrationTouchesOtherHostSessions(
                      state,
                      target.id,
                      newWorktreeId,
                      target.hostId,
                      options.mergeDestination === true
                    )
                  ? 'another host partition names the source'
                  : null
    if (refusal) {
      options.onRefused?.(refusal)
      return false
    }
    if (options.mergeDestination) {
      keepDestinationLineage(state, target.id, newWorktreeId)
    }
    // Drop only this locator's stamps: a full unreferenced-meta prune per move is quadratic in a batch.
    delete state.worktreeMeta[newWorktreeId]
    // A missing source leaves the move with no metadata save to schedule.
    invalidateWorktreeMetaStructureIndex(state.worktreeMeta)
    delete state.worktreeIdentityAliases?.[destinationAlias]
    for (const identityKey of stampKeys) {
      delete state.worktreeMetaByIdentity?.[identityKey]
    }
    metadata.migrateWorktreeIdentity(target, newWorktreeId, options.mergeDestination === true)
    return true
  }
}
