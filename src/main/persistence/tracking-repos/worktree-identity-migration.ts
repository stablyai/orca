import {
  folderWorkspaceKey,
  type WorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { withCrossStoreChildKey } from '../../../shared/worktree/lineage/cross-store-lineage-records'
import {
  workspaceSessionPartitionHostId,
  workspaceSessionPartitionIdsForHost
} from '../../../shared/workspace-session/workspace-session-partition-owner'
import {
  migrateWorkspaceSessionWorktreeIdentity,
  type WorktreeSessionPathRewriter
} from './worktree-identity-session-migration'
import { foldWorktreeSessionDestination } from './worktree-identity-session-merge'
import { replaceWorkspaceSessionPartitions } from '../restoring-sessions/workspace-session-partition-replacement'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

/** True when migrateWorktreeIdentity(state, oldWorktreeId, newWorktreeId) would overwrite state keyed by newWorktreeId (metadata aside). */
export function hasWorktreeIdentityMigrationCollision(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string
): boolean {
  const newWorkspaceKey = worktreeWorkspaceKey(newWorktreeId)
  // The reverse move edits a session only when the session already references the destination.
  const sessionCollides = (session: WorkspaceSessionState | undefined): boolean =>
    !!session &&
    migrateWorkspaceSessionWorktreeIdentity(session, newWorktreeId, oldWorktreeId) !== null
  // Children keep the parent's instance id, which the move would replace with the old id's.
  return (
    newWorktreeId in state.worktreeLineageById ||
    newWorkspaceKey in state.workspaceLineageByChildKey ||
    newWorkspaceKey in (state.crossStoreLineageByChildKey ?? {}) ||
    Object.values(state.worktreeLineageById).some(
      (lineage) => lineage.parentWorktreeId === newWorktreeId
    ) ||
    Object.values(state.workspaceLineageByChildKey).some(
      (lineage) => lineage.parentWorkspaceKey === newWorkspaceKey
    ) ||
    sessionCollides(state.workspaceSession) ||
    Object.values(state.workspaceSessionsByHostId ?? {}).some(sessionCollides) ||
    worktreeKeyedRecords(state).some((record) => newWorktreeId in record)
  )
}

/** True when migrateWorktreeIdentity(state, oldWorktreeId, newWorktreeId) would rewrite a session
 *  partition `hostId` does not own; canonical locator aliases stay host-scoped, so such a rewrite
 *  would strand the other host's saved session under an id its alias no longer names. */
export function worktreeIdentityMigrationTouchesOtherHostSessions(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId: ExecutionHostId,
  /** Two spellings of one checkout: another host's "last active workspace" pointer may follow. */
  allowActivePointers = false
): boolean {
  const owned = new Set<ExecutionHostId>(workspaceSessionPartitionIdsForHost(hostId))
  return Object.entries(state.workspaceSessionsByHostId ?? {}).some(
    ([partition, session]) =>
      !owned.has(workspaceSessionPartitionHostId(partition)) &&
      !!session &&
      migrateWorkspaceSessionWorktreeIdentity(
        allowActivePointers ? withoutActivePointers(session) : session,
        oldWorktreeId,
        newWorktreeId
      ) !== null
  )
}

/** The fields that only name which workspace was focused; they carry no saved rows. */
function withoutActivePointers(session: WorkspaceSessionState): WorkspaceSessionState {
  const {
    activeWorktreeId: _worktree,
    activeWorkspaceKey: _workspace,
    activeWorktreeIdsOnShutdown: _shutdown,
    lastVisitedAtByWorktreeId: _visited,
    ...rest
  } = session
  return { ...rest, activeWorktreeId: null }
}

export type WorktreeIdentityMigrationState = Pick<PersistedState, 'worktreeMeta'> &
  Partial<
    Pick<
      PersistedState,
      | 'worktreeMetaByIdentity'
      | 'worktreeLineageById'
      | 'workspaceLineageByChildKey'
      | 'crossStoreLineageByChildKey'
      | 'workspaceSession'
      | 'workspaceSessionsByHostId'
      | 'mobileClientTabSelectionsByDeviceId'
    >
  > & {
    ui?: Partial<PersistedState['ui']>
  }

/** Plain records keyed by worktree id; the migration moves and the collision check probes the same list. */
function worktreeKeyedRecords(state: WorktreeIdentityMigrationState): Record<string, unknown>[] {
  const ui = state.ui
  const records: (Record<string, unknown> | undefined)[] = [
    ...Object.values(state.mobileClientTabSelectionsByDeviceId ?? {}),
    ui?.explorerDisplayRootByWorktree,
    ui?.gitGraphFiltersByWorktree,
    ui?.showDotfilesByWorktree,
    ui?.notificationsMutedByWorktree
  ]
  return records.filter((record) => record !== undefined)
}

/** Mutate worktree references in place (sessions are replaced); return whether anything changed so callers can gate persistence. */
export function migrateWorktreeIdentity(
  state: WorktreeIdentityMigrationState,
  oldWorktreeId: string,
  newWorktreeId: string,
  /** Two spellings of one checkout: fold the destination's session rows in rather than overwrite. */
  mergeDestination = false,
  /** Restrict session partition migration to this host so same-id host twins stay isolated. */
  hostId?: ExecutionHostId,
  paths?: WorktreeSessionPathRewriter
): boolean {
  if (oldWorktreeId === newWorktreeId) {
    return false
  }
  const oldWorkspaceKey: WorkspaceKey = oldWorktreeId.startsWith('folder:')
    ? folderWorkspaceKey(oldWorktreeId.slice('folder:'.length))
    : worktreeWorkspaceKey(oldWorktreeId)
  const newWorkspaceKey = worktreeWorkspaceKey(newWorktreeId)
  const moveKey = <T>(
    record: Record<string, T>,
    mapValue: (value: T) => T = (value) => value
  ): boolean => {
    if (!(oldWorktreeId in record)) {
      return false
    }
    record[newWorktreeId] = mapValue(record[oldWorktreeId])
    delete record[oldWorktreeId]
    return true
  }
  let changed = moveKey(state.worktreeMeta)
  // Retain the prior ID so existing terminal sessions do not become orphans.
  const newMeta = state.worktreeMeta[newWorktreeId]
  if (newMeta) {
    const prior = newMeta.priorWorktreeIds ?? []
    if (!prior.includes(oldWorktreeId)) {
      // Replace the row: saves memoize each row's JSON by reference, so an in-place edit is never written.
      const withPrior = { ...newMeta, priorWorktreeIds: [...prior, oldWorktreeId] }
      state.worktreeMeta[newWorktreeId] = withPrior
      const byIdentity = state.worktreeMetaByIdentity ?? {}
      for (const identityKey of Object.keys(byIdentity)) {
        if (byIdentity[identityKey] === newMeta) {
          byIdentity[identityKey] = withPrior
        }
      }
      changed = true
    }
  }

  const worktreeLineageById = state.worktreeLineageById
  if (worktreeLineageById) {
    changed = moveKey(worktreeLineageById) || changed
    const movedLineage = worktreeLineageById[newWorktreeId]
    if (movedLineage && movedLineage.worktreeId === oldWorktreeId) {
      movedLineage.worktreeId = newWorktreeId
      // Repairing an already-rekeyed row still needs a save.
      changed = true
    }
    // Keep children's path-derived parent IDs consistent; parent instance identity stays stable.
    for (const lineage of Object.values(worktreeLineageById)) {
      if (lineage.parentWorktreeId === oldWorktreeId) {
        lineage.parentWorktreeId = newWorktreeId
        changed = true
      }
    }
  }

  const workspaceLineageByChildKey = state.workspaceLineageByChildKey
  if (workspaceLineageByChildKey && oldWorkspaceKey in workspaceLineageByChildKey) {
    const lineage = workspaceLineageByChildKey[oldWorkspaceKey]
    workspaceLineageByChildKey[newWorkspaceKey] = {
      ...lineage,
      childWorkspaceKey: newWorkspaceKey
    }
    delete workspaceLineageByChildKey[oldWorkspaceKey]
    changed = true
  }
  // Only the child moves; a cross-store parent names another store's workspace, never this one.
  if (state.crossStoreLineageByChildKey && oldWorkspaceKey in state.crossStoreLineageByChildKey) {
    state.crossStoreLineageByChildKey[newWorkspaceKey] = withCrossStoreChildKey(
      state.crossStoreLineageByChildKey[oldWorkspaceKey],
      newWorkspaceKey
    )
    delete state.crossStoreLineageByChildKey[oldWorkspaceKey]
    changed = true
  }
  if (workspaceLineageByChildKey) {
    for (const [childKey, lineage] of Object.entries(workspaceLineageByChildKey)) {
      if (lineage.parentWorkspaceKey === oldWorkspaceKey) {
        workspaceLineageByChildKey[childKey as WorkspaceKey] = {
          ...lineage,
          parentWorkspaceKey: newWorkspaceKey
        }
        changed = true
      }
    }
  }

  changed =
    migrateWorktreeSessions(state, oldWorktreeId, newWorktreeId, mergeDestination, hostId, paths) ||
    changed
  for (const record of worktreeKeyedRecords(state)) {
    changed = moveKey(record) || changed
  }

  return changed
}

export function migrateSharedWorktreeSessions(
  state: WorktreeIdentityMigrationState,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId: ExecutionHostId,
  paths: WorktreeSessionPathRewriter
): boolean {
  let changed = migrateWorktreeSessions(state, oldWorktreeId, newWorktreeId, true, hostId, paths)
  // Another host still uses the original preferences and may already own the destination.
  for (const record of worktreeKeyedRecords(state)) {
    if (oldWorktreeId in record && !(newWorktreeId in record)) {
      record[newWorktreeId] = structuredClone(record[oldWorktreeId])
      changed = true
    }
  }
  return changed
}

function migrateWorktreeSessions(
  state: WorktreeIdentityMigrationState,
  oldWorktreeId: string,
  newWorktreeId: string,
  mergeDestination: boolean,
  hostId?: ExecutionHostId,
  paths?: WorktreeSessionPathRewriter
): boolean {
  let changed = false
  // Publish replacements: rollback of an in-flight session write keeps the previous objects.
  const migrateSession = (session: WorkspaceSessionState): WorkspaceSessionState | null => {
    const preserveFocus = Boolean(
      hostId &&
      session.activeWorkspaceExecutionHostId &&
      workspaceSessionPartitionHostId(session.activeWorkspaceExecutionHostId) !== hostId
    )
    const migrated = migrateWorkspaceSessionWorktreeIdentity(
      session,
      oldWorktreeId,
      newWorktreeId,
      {
        preserveFocus,
        paths
      }
    )
    // Merge after rewriting source paths so existing destination rows are never rebased twice.
    return mergeDestination && migrated
      ? (foldWorktreeSessionDestination(session, oldWorktreeId, newWorktreeId, migrated) ??
          migrated)
      : migrated
  }
  const ownedPartitionHosts = hostId
    ? new Set<ExecutionHostId>(workspaceSessionPartitionIdsForHost(hostId))
    : null
  const localSession =
    (!ownedPartitionHosts || ownedPartitionHosts.has(LOCAL_EXECUTION_HOST_ID)) &&
    state.workspaceSession &&
    migrateSession(state.workspaceSession)
  if (localSession) {
    state.workspaceSession = localSession
    changed = true
  }
  const partitions = replaceWorkspaceSessionPartitions(
    state.workspaceSessionsByHostId,
    (session, partitionHostId) =>
      ownedPartitionHosts &&
      !ownedPartitionHosts.has(workspaceSessionPartitionHostId(partitionHostId))
        ? null
        : migrateSession(session)
  )
  if (partitions !== state.workspaceSessionsByHostId) {
    state.workspaceSessionsByHostId = partitions
    changed = true
  }
  return changed
}
