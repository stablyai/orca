import { invalidateWorktreeMetaStructureIndex } from '../worktree-metadata/worktree-meta-structure-index'
import {
  type HostWorktreeTarget,
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import {
  type PlacedTabsMove,
  hasWorktreeIdentityMigrationCollision,
  worktreeIdentityMigrationTouchesOtherHostSessions
} from '../../tracking-repos/worktree-identity-migration'
import { keepDestinationLineage } from '../../tracking-repos/worktree-identity-session-merge'
import { isIdentityStampWorktreeMeta } from '../worktree-metadata/worktree-meta-write-normalization'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  holdSavedPlacedEditorTabs,
  movePlacedEditorTabs
} from '../workspace-sessions/placed-editor-tab-move'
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
type WorktreeIdentityAdoptionOptions = {
  replaceDestinationMeta?: boolean
  mergeDestination?: boolean
  moveFolderPaths?: boolean
  movePlacedTabs?: PlacedTabsMove
  /** Names the check that refused, for callers that log a one-time migration. */
  onRefused?: (reason: string) => void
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
    options: WorktreeIdentityAdoptionOptions = {}
  ): boolean {
    const move = planWorktreeIdentityAdoption(
      this[worktreeIdentityAdoptionContext],
      target,
      newWorktreeId,
      options
    )
    if (!move) {
      return false
    }
    move()
    return true
  }
}

export function relocateFolderWorkspaceIdentities(
  context: WorktreeIdentityAdoptionContext & {
    runtime: Pick<StoreRuntimeState, 'state' | 'heldLayouts'>
  },
  repo: Repo,
  path: string
): { oldId: string; newId: string }[] {
  const oldRoot = getRepoMainWorktreeId(repo)
  const newRoot = getRepoMainWorktreeId({ ...repo, path })
  const meta = context.metadata.getAllWorktreeMetaForHost('local', repo.id)
  const oldIds = new Set([oldRoot, ...findExtraFolderWorkspaceIds(repo, meta)])
  const moves = [...oldIds].map((oldId) => {
    const newId = newRoot + oldId.slice(oldRoot.length)
    const move = planWorktreeIdentityAdoption(
      context,
      hostWorktreeTargetForRepo(oldId, repo),
      newId,
      {
        moveFolderPaths: true,
        movePlacedTabs: (session) => movePlacedEditorTabs(context.runtime, session, oldId, newId)
      }
    )
    if (!move || oldIds.has(newId)) {
      throw new Error(`Cannot move the workspace without overwriting saved state: ${newId}`)
    }
    return { oldId, newId, move }
  })
  // Before the first move: two workspaces of the project can save the same path.
  holdSavedPlacedEditorTabs(context.runtime, oldIds)
  for (const { move } of moves) {
    move()
  }
  return moves.map(({ oldId, newId }) => ({ oldId, newId }))
}

function planWorktreeIdentityAdoption(
  { runtime, metadata }: WorktreeIdentityAdoptionContext,
  target: HostWorktreeTarget,
  newWorktreeId: string,
  options: WorktreeIdentityAdoptionOptions = {}
): (() => void) | null {
  const { state } = runtime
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
                hasWorktreeIdentityMigrationCollision(
                  state,
                  target.id,
                  newWorktreeId,
                  options.moveFolderPaths
                )
              ? 'destination has sessions or lineage'
              : worktreeIdentityMigrationTouchesOtherHostSessions(
                    state,
                    target.id,
                    newWorktreeId,
                    target.hostId,
                    options.mergeDestination === true,
                    options.moveFolderPaths
                  )
                ? 'another host partition names the source'
                : null
  if (refusal) {
    options.onRefused?.(refusal)
    return null
  }
  return () => {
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
    metadata.migrateWorktreeIdentity(
      target,
      newWorktreeId,
      options.mergeDestination,
      options.moveFolderPaths,
      options.movePlacedTabs
    )
  }
}
