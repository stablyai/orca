import {
  classifyWorktreeBaseChange,
  type WorktreeBaseWatchTarget
} from './worktree-base-directory-event-filter'
import {
  isWatchedWorktreeStructureExternalToCreate,
  matchOwnCreateEchoHoldId
} from '../../catalog/orca-worktree-mutation-echo'
import {
  EMPTY_HEAD_IDENTITY_SCOPE,
  mergeHeadIdentityScopes,
  type WorktreeHeadIdentityScope
} from '../head-identity/worktree-head-identity-scope'

type WorktreeBaseWatcherEvent = {
  type: 'create' | 'update' | 'delete'
  path: string
  resync?: boolean
}

export type WorktreeBaseCollectedChanges = {
  structureRepoIds: string[]
  externalStructureRepoIds?: string[]
  nonOwnCreateEchoRepoIds?: string[]
  ownCreateEchoHoldIds?: ReadonlyMap<string, number>
  gitStatusRepoIds: string[]
  headIdentityRepoIds: string[]
  headMoveRepoIds: string[]
  externalHeadMoveRepoIds?: string[]
  headIdentityScope: WorktreeHeadIdentityScope
  gitStatusScope: WorktreeHeadIdentityScope
}

export function hasCollectedWorktreeBaseChanges(changes: WorktreeBaseCollectedChanges): boolean {
  return [changes.structureRepoIds, changes.gitStatusRepoIds, changes.headIdentityRepoIds].some(
    (ids) => ids.length > 0
  )
}

type ChangeBuckets = {
  structureRepoIds: Set<string>
  externalStructureRepoIds: Set<string>
  ownCreateEchoHoldIds: Map<string, number>
  nonOwnCreateEchoRepoIds: Set<string>
  gitStatusRepoIds: Set<string>
  headIdentityRepoIds: Set<string>
  headMoveRepoIds: Set<string>
  externalHeadMoveRepoIds: Set<string>
  headIdentityScope: WorktreeHeadIdentityScope
  gitStatusScope: WorktreeHeadIdentityScope
}

function emptyBuckets(): ChangeBuckets {
  return {
    structureRepoIds: new Set<string>(),
    externalStructureRepoIds: new Set<string>(),
    ownCreateEchoHoldIds: new Map<string, number>(),
    nonOwnCreateEchoRepoIds: new Set<string>(),
    gitStatusRepoIds: new Set<string>(),
    headIdentityRepoIds: new Set<string>(),
    headMoveRepoIds: new Set<string>(),
    externalHeadMoveRepoIds: new Set<string>(),
    headIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    gitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE
  }
}

function addMatchingChange(
  target: WorktreeBaseWatchTarget,
  event: WorktreeBaseWatcherEvent,
  buckets: ChangeBuckets
): void {
  const change = classifyWorktreeBaseChange(target, event)
  for (const repoId of change.structureRepoIds) {
    buckets.structureRepoIds.add(repoId)
    if (change.structureAttribution) {
      const holdId = matchOwnCreateEchoHoldId(repoId, change.structureAttribution)
      if (holdId === null) {
        buckets.nonOwnCreateEchoRepoIds.add(repoId)
        if (isWatchedWorktreeStructureExternalToCreate(repoId, change.structureAttribution)) {
          buckets.externalStructureRepoIds.add(repoId)
        }
      } else {
        const existing = buckets.ownCreateEchoHoldIds.get(repoId)
        if (existing !== undefined && existing !== holdId) {
          buckets.nonOwnCreateEchoRepoIds.add(repoId)
        } else {
          buckets.ownCreateEchoHoldIds.set(repoId, holdId)
        }
      }
    }
  }
  for (const repoId of change.gitStatusRepoIds) {
    buckets.gitStatusRepoIds.add(repoId)
  }
  for (const repoId of change.headIdentityRepoIds) {
    buckets.headIdentityRepoIds.add(repoId)
  }
  for (const repoId of change.headMoveRepoIds) {
    buckets.headMoveRepoIds.add(repoId)
    if (
      !change.headMoveAttribution ||
      matchOwnCreateEchoHoldId(repoId, change.headMoveAttribution) === null
    ) {
      buckets.externalHeadMoveRepoIds.add(repoId)
    }
  }
  buckets.headIdentityScope = mergeHeadIdentityScopes(
    buckets.headIdentityScope,
    change.headIdentityScope
  )
  buckets.gitStatusScope = mergeHeadIdentityScopes(buckets.gitStatusScope, change.gitStatusScope)
}

function toCollectedChanges(buckets: ChangeBuckets): WorktreeBaseCollectedChanges {
  const ownCreateEchoHoldIds = new Map<string, number>()
  for (const [repoId, holdId] of buckets.ownCreateEchoHoldIds) {
    if (!buckets.nonOwnCreateEchoRepoIds.has(repoId)) {
      ownCreateEchoHoldIds.set(repoId, holdId)
    }
  }
  return {
    structureRepoIds: [...buckets.structureRepoIds],
    externalStructureRepoIds: [...buckets.externalStructureRepoIds],
    nonOwnCreateEchoRepoIds: [...buckets.nonOwnCreateEchoRepoIds],
    ownCreateEchoHoldIds,
    gitStatusRepoIds: [...buckets.gitStatusRepoIds],
    headIdentityRepoIds: [...buckets.headIdentityRepoIds],
    headMoveRepoIds: [...buckets.headMoveRepoIds],
    externalHeadMoveRepoIds: [...buckets.externalHeadMoveRepoIds],
    headIdentityScope: buckets.headIdentityScope,
    gitStatusScope: buckets.gitStatusScope
  }
}

export function collectLocalWorktreeBaseChanges(
  target: WorktreeBaseWatchTarget,
  events: WorktreeBaseWatcherEvent[]
): WorktreeBaseCollectedChanges {
  const buckets = emptyBuckets()
  for (const event of events) {
    addMatchingChange(target, event, buckets)
  }
  return toCollectedChanges(buckets)
}
