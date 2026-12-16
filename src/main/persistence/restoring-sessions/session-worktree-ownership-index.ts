import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { worktreeRetentionIdComparisonKey } from '../../workspaces/catalog/worktree-retention-path-comparison'

type PlatformOwnerLookup = {
  readonly rawWorktreeIds: Set<string>
  readonly comparisonKeys: Set<string>
}

export type SessionWorktreeOwnersCache = {
  readonly allOwnerKeys: Set<string>
  readonly byPlatform: Map<NodeJS.Platform, PlatformOwnerLookup>
}

const sessionOwnersCache = new WeakMap<WorkspaceSessionState, SessionWorktreeOwnersCache>()

export function getOrBuildSessionWorktreeOwnersCache(
  session: WorkspaceSessionState,
  collectKeys: (
    session: WorkspaceSessionState,
    add: (ownerKey: string | null | undefined) => void
  ) => void
): SessionWorktreeOwnersCache {
  const cached = sessionOwnersCache.get(session)
  if (cached) {
    return cached
  }
  const allOwnerKeys = new Set<string>()
  collectKeys(session, (ownerKey) => {
    if (ownerKey) {
      allOwnerKeys.add(ownerKey)
    }
  })
  const built: SessionWorktreeOwnersCache = { allOwnerKeys, byPlatform: new Map() }
  sessionOwnersCache.set(session, built)
  return built
}

function getOrBuildPlatformOwnerLookup(
  cache: SessionWorktreeOwnersCache,
  platform: NodeJS.Platform,
  resolveWorktreeId: (ownerKey: string) => string | null
): PlatformOwnerLookup {
  const cached = cache.byPlatform.get(platform)
  if (cached) {
    return cached
  }
  const rawWorktreeIds = new Set<string>()
  const comparisonKeys = new Set<string>()
  for (const ownerKey of cache.allOwnerKeys) {
    const worktreeId = resolveWorktreeId(ownerKey)
    if (!worktreeId) {
      continue
    }
    rawWorktreeIds.add(worktreeId)
    const comparisonKey = worktreeRetentionIdComparisonKey(worktreeId, platform)
    if (comparisonKey) {
      comparisonKeys.add(comparisonKey)
    }
  }
  const built: PlatformOwnerLookup = { rawWorktreeIds, comparisonKeys }
  cache.byPlatform.set(platform, built)
  return built
}

export function matchSessionWorktreeOwners(
  session: WorkspaceSessionState,
  candidateIds: ReadonlySet<string>,
  platform: NodeJS.Platform,
  owners: Set<string>,
  collectKeys: (
    session: WorkspaceSessionState,
    add: (ownerKey: string | null | undefined) => void
  ) => void,
  resolveWorktreeId: (ownerKey: string) => string | null
): Set<string> {
  if (candidateIds.size === 0) {
    return owners
  }
  const cache = getOrBuildSessionWorktreeOwnersCache(session, collectKeys)
  const lookup = getOrBuildPlatformOwnerLookup(cache, platform, resolveWorktreeId)
  for (const candidateId of candidateIds) {
    if (owners.has(candidateId)) {
      continue
    }
    if (cache.allOwnerKeys.has(candidateId) || lookup.rawWorktreeIds.has(candidateId)) {
      owners.add(candidateId)
      continue
    }
    const comparisonKey = worktreeRetentionIdComparisonKey(candidateId, platform)
    if (comparisonKey && lookup.comparisonKeys.has(comparisonKey)) {
      owners.add(candidateId)
    }
  }
  return owners
}

export function matchPersistedSessionWorktreeOwners(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  candidateIds: ReadonlySet<string>,
  platform: NodeJS.Platform,
  owners: Set<string>,
  collectKeys: (
    session: WorkspaceSessionState,
    add: (ownerKey: string | null | undefined) => void
  ) => void,
  resolveWorktreeId: (ownerKey: string) => string | null
): Set<string> {
  if (candidateIds.size === 0) {
    return owners
  }
  matchSessionWorktreeOwners(
    state.workspaceSession,
    candidateIds,
    platform,
    owners,
    collectKeys,
    resolveWorktreeId
  )
  for (const session of Object.values(state.workspaceSessionsByHostId ?? {})) {
    if (session) {
      matchSessionWorktreeOwners(
        session,
        candidateIds,
        platform,
        owners,
        collectKeys,
        resolveWorktreeId
      )
    }
  }
  return owners
}
