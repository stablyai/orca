import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  personWorkspacePartition,
  type WorkspaceSessionPartitionId
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { workspaceSessionPartitionIdsForHost } from '../../../shared/workspace-session/workspace-session-partition-owner'
import { isWslMoveWorkspaceSessionFrozen } from '../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { WorkspaceSessionOwnerRemovalOptions } from './session-owner-fields'
export type { WorkspaceSessionOwnerRemovalOptions }
import { noteSlicedSessionPatch } from '../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { withMissingWorkspaceTexts } from './missing-workspace-unsaved-texts'
import { noteSavedPanesRemoved } from './saved-panes-removed'
import { removeWorkspaceSessionOwnersStructurally } from './session-owner-removal-structural'

/** Frozen WSL sessions must survive pruning for downgrade. */
export function withoutWslMoveFrozenOwners(ownerKeys: ReadonlySet<string>): ReadonlySet<string> {
  const kept = [...ownerKeys].filter((ownerKey) => !isWslMoveWorkspaceSessionFrozen(ownerKey))
  return kept.length === ownerKeys.size ? ownerKeys : new Set(kept)
}

/** The partitions a workspace's saved session may be in: a teammate's own workspace is in the
 *  teammates' partition alone, whatever host a caller names; any other is in its host's. */
export function workspaceSessionPartitionIdsFor(
  worktreeId: string,
  hostId: string | null | undefined
): WorkspaceSessionPartitionId[] {
  const person = personWorkspacePartition(worktreeId)
  return person ? [person] : workspaceSessionPartitionIdsForHost(hostId)
}

/** Delete every partition copy or load may resurrect the workspace; folder host ownership can be inferred. */
export function removeWorkspaceSessionOwnerEverywhere(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  ownerKey: string,
  options: { advanceTerminalTopologyRevision?: boolean } = {}
): void {
  if (isWslMoveWorkspaceSessionFrozen(ownerKey)) {
    return
  }
  const local = state.workspaceSession
  state.workspaceSession = removeWorkspaceSessionOwner(local, ownerKey, options)!
  noteSavedPanesRemoved(local, state.workspaceSession)
  const partitions = state.workspaceSessionsByHostId
  if (!partitions) {
    return
  }
  let next: Record<string, WorkspaceSessionState> | null = null
  for (const [hostId, partition] of Object.entries(partitions)) {
    if (!partition) {
      continue
    }
    const updated = removeWorkspaceSessionOwner(partition, ownerKey, options)!
    noteSavedPanesRemoved(partition, updated)
    if (next) {
      next[hostId] = updated
    } else if (updated !== partition) {
      next = { ...partitions, [hostId]: updated }
    }
  }
  if (next) {
    state.workspaceSessionsByHostId = next
  }
}

export function removeWorkspaceSessionOwner(
  session: WorkspaceSessionState | undefined,
  ownerKey: string,
  options: { advanceTerminalTopologyRevision?: boolean } = {}
): WorkspaceSessionState | undefined {
  if (!session) {
    return session
  }

  const next = removeWorkspaceSessionOwnersStructurally(session, new Set([ownerKey]), options)
  if (next !== session) {
    noteSlicedSessionPatch(session, next, [ownerKey])
  }
  return next
}

// Clone once and scan each collection once for all owners, avoiding per-owner work across host partitions.
export function removeWorkspaceSessionOwners(
  session: WorkspaceSessionState | undefined,
  ownerKeys: ReadonlySet<string>,
  options: WorkspaceSessionOwnerRemovalOptions = {}
): WorkspaceSessionState | undefined {
  if (!session || ownerKeys.size === 0) {
    return session
  }

  const next = removeWorkspaceSessionOwnersStructurally(session, ownerKeys, options)
  const { keepsUnsavedTexts } = options
  return keepsUnsavedTexts && next !== session
    ? withMissingWorkspaceTexts(session, next, [...ownerKeys].filter(keepsUnsavedTexts))
    : next
}

export function removeWorkspaceSessionOwnersEverywhere(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  allOwnerKeys: ReadonlySet<string>
): void {
  const ownerKeys = withoutWslMoveFrozenOwners(allOwnerKeys)
  if (ownerKeys.size === 0) {
    return
  }
  const local = state.workspaceSession
  state.workspaceSession = removeWorkspaceSessionOwners(local, ownerKeys)!
  noteSavedPanesRemoved(local, state.workspaceSession)
  const partitions = state.workspaceSessionsByHostId
  if (!partitions) {
    return
  }
  let next: Record<string, WorkspaceSessionState> | null = null
  for (const [hostId, partition] of Object.entries(partitions)) {
    if (!partition) {
      continue
    }
    const updated = removeWorkspaceSessionOwners(partition, ownerKeys)!
    noteSavedPanesRemoved(partition, updated)
    if (next) {
      next[hostId] = updated
    } else if (updated !== partition) {
      next = { ...partitions, [hostId]: updated }
    }
  }
  if (next) {
    state.workspaceSessionsByHostId = next
  }
}

/** The workspace a session record row names, if it names one. */
export function sessionRowWorktreeId(row: unknown): string | undefined {
  return typeof row === 'object' &&
    row !== null &&
    'worktreeId' in row &&
    typeof row.worktreeId === 'string'
    ? row.worktreeId
    : undefined
}
