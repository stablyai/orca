import {
  deleteLineageRecordKey,
  setLineageRecordKey
} from '../../../shared/worktree/lineage/lineage-record-census'
import {
  type WorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { preserveFolderLineageUncertainty } from '../../../shared/worktree/lineage/lineage-uncertainty'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { withCrossStoreChildKey } from '../../../shared/worktree/lineage/cross-store-lineage-records'
import { migrateWorkspaceSessionWorktreeIdentity } from './worktree-identity-session-migration'
import { replaceWorkspaceSessionPartitions } from '../restoring-sessions/workspace-session-partition-replacement'

/** Mutate worktree references in place (sessions are replaced); return whether anything changed so callers can gate persistence. */
export function migrateWorktreeIdentity(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string
): boolean {
  if (oldWorktreeId === newWorktreeId) {
    return false
  }
  const oldWorkspaceKey = worktreeWorkspaceKey(oldWorktreeId)
  const newWorkspaceKey = worktreeWorkspaceKey(newWorktreeId)
  const moveKey = <T>(
    record: Record<string, T>,
    mapValue: (value: T) => T = (value) => value
  ): boolean => {
    if (!(oldWorktreeId in record)) {
      return false
    }
    // Counted writes: this also moves lineage keys (see lineage-record-census).
    setLineageRecordKey(record, newWorktreeId, mapValue(record[oldWorktreeId]))
    deleteLineageRecordKey(record, oldWorktreeId)
    return true
  }
  let changed = moveKey(state.worktreeMeta)
  // Retain the prior ID so existing terminal sessions do not become orphans.
  const newMeta = state.worktreeMeta[newWorktreeId]
  if (newMeta) {
    const prior = newMeta.priorWorktreeIds ?? []
    if (!prior.includes(oldWorktreeId)) {
      newMeta.priorWorktreeIds = [...prior, oldWorktreeId]
      changed = true
    }
  }

  changed = moveKey(state.worktreeLineageById) || changed
  const movedLineage = state.worktreeLineageById[newWorktreeId]
  if (movedLineage && movedLineage.worktreeId === oldWorktreeId) {
    movedLineage.worktreeId = newWorktreeId
    // Repairing an already-rekeyed row still needs a save.
    changed = true
  }
  // Keep children's path-derived parent IDs consistent; parent instance identity stays stable.
  for (const lineage of Object.values(state.worktreeLineageById)) {
    if (lineage.parentWorktreeId === oldWorktreeId) {
      lineage.parentWorktreeId = newWorktreeId
      changed = true
    }
  }

  if (oldWorkspaceKey in state.workspaceLineageByChildKey) {
    preserveFolderLineageUncertainty(state, oldWorkspaceKey)
    preserveFolderLineageUncertainty(state, newWorkspaceKey)
    const lineage = state.workspaceLineageByChildKey[oldWorkspaceKey]
    setLineageRecordKey(state.workspaceLineageByChildKey, newWorkspaceKey, {
      ...lineage,
      childWorkspaceKey: newWorkspaceKey
    })
    deleteLineageRecordKey(state.workspaceLineageByChildKey, oldWorkspaceKey)
    changed = true
  }
  // Only the child moves; a cross-store parent names another store's workspace, never this one.
  if (state.crossStoreLineageByChildKey && oldWorkspaceKey in state.crossStoreLineageByChildKey) {
    setLineageRecordKey(
      state.crossStoreLineageByChildKey,
      newWorkspaceKey,
      withCrossStoreChildKey(state.crossStoreLineageByChildKey[oldWorkspaceKey], newWorkspaceKey)
    )
    deleteLineageRecordKey(state.crossStoreLineageByChildKey, oldWorkspaceKey)
    changed = true
  }
  for (const [childKey, lineage] of Object.entries(state.workspaceLineageByChildKey)) {
    if (lineage.parentWorkspaceKey === oldWorkspaceKey) {
      setLineageRecordKey(state.workspaceLineageByChildKey, childKey as WorkspaceKey, {
        ...lineage,
        parentWorkspaceKey: newWorkspaceKey
      })
      changed = true
    }
  }

  // Publish replacements: rollback of an in-flight session write keeps the previous objects.
  const localSession =
    state.workspaceSession &&
    migrateWorkspaceSessionWorktreeIdentity(state.workspaceSession, oldWorktreeId, newWorktreeId)
  if (localSession) {
    state.workspaceSession = localSession
    changed = true
  }
  const partitions = replaceWorkspaceSessionPartitions(state.workspaceSessionsByHostId, (session) =>
    migrateWorkspaceSessionWorktreeIdentity(session, oldWorktreeId, newWorktreeId)
  )
  if (partitions !== state.workspaceSessionsByHostId) {
    state.workspaceSessionsByHostId = partitions
    changed = true
  }
  for (const selectionsByWorktree of Object.values(
    state.mobileClientTabSelectionsByDeviceId ?? {}
  )) {
    changed = moveKey(selectionsByWorktree) || changed
  }
  if (state.ui?.explorerDisplayRootByWorktree) {
    changed = moveKey(state.ui.explorerDisplayRootByWorktree) || changed
  }
  if (state.ui?.gitGraphFiltersByWorktree) {
    changed = moveKey(state.ui.gitGraphFiltersByWorktree) || changed
  }
  const showDotfiles = state.ui?.showDotfilesByWorktree
  if (showDotfiles) {
    changed = moveKey(showDotfiles) || changed
  }
  const notificationsMuted = state.ui?.notificationsMutedByWorktree
  if (notificationsMuted) {
    changed = moveKey(notificationsMuted) || changed
  }

  return changed
}
