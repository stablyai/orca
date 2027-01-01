import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { type WorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  removeWorkspaceSessionOwners,
  withoutWslMoveFrozenOwners
} from '../restoring-sessions/session-owner-removal'
import { ownedByPairedHost } from '../restoring-sessions/persisted-repo-workspace-keys'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { mayBeWslMovedRepo } from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { isWslMoveProjectSessionFrozen } from '../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { pruneUnreferencedWorktreeIdentityMeta } from '../loading-store/worktree-metadata/worktree-identity-metadata'

/** A null `hostId` means every host this desktop owns; a paired server's rows are not listed here. */
export function pruneWorktreeStateForRepo(
  state: PersistedState,
  id: string,
  hostId: ExecutionHostId | null,
  pruneMobileClientTabSelections: (matchesWorktreeId: (worktreeId: string) => boolean) => void
): void {
  // A moved repo's id names its host's live workspaces and its kept chats' metadata; this
  // desktop's removal (or one the record can't prove unmoved) leaves all of them for the sweep.
  if (
    (hostId === null || hostId === LOCAL_EXECUTION_HOST_ID) &&
    (mayBeWslMovedRepo(id) || isWslMoveProjectSessionFrozen({ repoId: id }))
  ) {
    return
  }
  const prefix = `${id}::`
  // Capture host stamps before deletion or later checks could misclassify SSH rows as local.
  const hostMembership = new Map<string, boolean>()
  const belongsToHost = (key: string): boolean => {
    if (!key.startsWith(prefix)) {
      return false
    }
    if (hostId === null) {
      return !ownedByPairedHost(state.worktreeMeta[key]?.hostId)
    }
    const cached = hostMembership.get(key)
    if (cached !== undefined) {
      return cached
    }
    // Unstamped legacy metadata defaults local; remote pruning cannot claim it safely.
    const metaHostId = state.worktreeMeta[key]?.hostId ?? LOCAL_EXECUTION_HOST_ID
    const result = metaHostId === hostId
    hostMembership.set(key, result)
    return result
  }
  // Collect owner keys before deleting metadata; per-partition gates prevent orphan resurrection across hosts.
  const ownerKeysToPrune = new Set<string>()
  const collectPrefixedKeys = (keys: Iterable<string>): void => {
    for (const key of keys) {
      const rawKey = isWorktreeHostIdentity(key) ? getWorktreeIdFromHostIdentity(key) : key
      const keyHost = isWorktreeHostIdentity(key) ? key.slice(0, key.indexOf('|')) : null
      // Bare keys defer host proof to partitions; qualified keys require matching hosts here.
      // Empty qualifiers live in local and must be claimed by local pruning to prevent resurrection.
      const belongsToPrunedHost =
        hostId === null
          ? !ownedByPairedHost(keyHost)
          : keyHost === null ||
            keyHost === hostId ||
            (keyHost === '' && hostId === LOCAL_EXECUTION_HOST_ID)
      if (belongsToPrunedHost && rawKey.startsWith(prefix)) {
        ownerKeysToPrune.add(key)
      }
    }
  }
  // Pane-keyed evidence can own workspaces with no metadata/visit rows; collect it to avoid permanent orphans.
  const collectScannedRecordOwners = (session: WorkspaceSessionState | undefined): void => {
    collectPrefixedKeys(Object.keys(session?.lastVisitedAtByWorktreeId ?? {}))
    collectPrefixedKeys(
      Object.values(session?.sleepingAgentSessionsByPaneKey ?? {}).map(
        (record) => record.worktreeId
      )
    )
    collectPrefixedKeys(
      Object.values(session?.terminalSurfaceTombstonesByPaneKey ?? {}).map(
        (tombstone) => tombstone.worktreeId
      )
    )
    collectPrefixedKeys(
      Object.values(session?.closedTerminalTabTombstonesByTabId ?? {}).map(
        (record) => record.worktreeId
      )
    )
  }
  collectPrefixedKeys(Object.keys(state.worktreeMeta))
  collectScannedRecordOwners(state.workspaceSession)
  for (const session of Object.values(state.workspaceSessionsByHostId ?? {})) {
    collectScannedRecordOwners(session)
  }

  for (const key of Object.keys(state.worktreeMeta)) {
    if (belongsToHost(key)) {
      delete state.worktreeMeta[key]
    }
  }
  for (const alias of Object.keys(state.worktreeIdentityAliases ?? {})) {
    const rawId = getWorktreeIdFromHostIdentity(alias)
    const aliasHost = getExecutionHostIdFromWorktreeHostIdentity(alias)
    const prunesAlias = hostId === null ? !ownedByPairedHost(aliasHost) : aliasHost === hostId
    if (rawId.startsWith(prefix) && prunesAlias) {
      delete state.worktreeIdentityAliases?.[alias]
    }
  }
  pruneUnreferencedWorktreeIdentityMeta(state)
  // Host-scoped removal preserves sibling sessions; only full removal may clear all partitions.
  const pruneLegacyLocalSession = hostId === null || hostId === LOCAL_EXECUTION_HOST_ID
  const pruneAllHostPartitions = hostId === null
  if (pruneLegacyLocalSession) {
    state.workspaceSession = removeWorkspaceSessionOwners(
      state.workspaceSession,
      withoutWslMoveFrozenOwners(ownerKeysToPrune)
    )!
  }
  if (state.workspaceSessionsByHostId) {
    let nextByHost: Partial<Record<string, WorkspaceSessionState>> = state.workspaceSessionsByHostId
    for (const [partitionHostId, session] of Object.entries(state.workspaceSessionsByHostId)) {
      if (
        pruneAllHostPartitions ? ownedByPairedHost(partitionHostId) : partitionHostId !== hostId
      ) {
        continue
      }
      const pruned = removeWorkspaceSessionOwners(session, ownerKeysToPrune)
      if (pruned && pruned !== session) {
        if (nextByHost === state.workspaceSessionsByHostId) {
          nextByHost = { ...state.workspaceSessionsByHostId }
        }
        nextByHost[partitionHostId] = pruned
      }
    }
    if (nextByHost !== state.workspaceSessionsByHostId) {
      state.workspaceSessionsByHostId = nextByHost
    }
  }
  for (const [childId, lineage] of Object.entries(state.worktreeLineageById)) {
    if (belongsToHost(childId) || belongsToHost(lineage.parentWorktreeId)) {
      delete state.worktreeLineageById[childId]
    }
  }
  for (const [childKey, lineage] of Object.entries(state.workspaceLineageByChildKey)) {
    const childScope = parseWorkspaceKey(childKey)
    const parentScope = parseWorkspaceKey(lineage.parentWorkspaceKey)
    if (childScope?.type === 'worktree' && belongsToHost(childScope.worktreeId)) {
      delete state.workspaceLineageByChildKey[childKey as WorkspaceKey]
      continue
    }
    if (parentScope?.type === 'worktree' && belongsToHost(parentScope.worktreeId)) {
      delete state.workspaceLineageByChildKey[childKey as WorkspaceKey]
    }
  }
  // Only the child decides: a parent in another store shares no repo ids with this one.
  for (const childKey of Object.keys(state.crossStoreLineageByChildKey ?? {})) {
    const childScope = parseWorkspaceKey(childKey)
    if (childScope?.type === 'worktree' && belongsToHost(childScope.worktreeId)) {
      delete state.crossStoreLineageByChildKey?.[childKey]
    }
  }
  pruneMobileClientTabSelections(belongsToHost)
}
