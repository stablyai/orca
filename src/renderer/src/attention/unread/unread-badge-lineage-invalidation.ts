import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { normalizeWorkspaceCreatorProvenance } from '../../../../shared/workspace/identity/workspace-creator-provenance'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../shared/worktree/types'

type LineageRow = Worktree & { lineage?: unknown; workspaceLineage?: unknown }

export function sameCreatorProvenance(previous: unknown, next: unknown): boolean {
  if (previous === next) {
    return true
  }
  const left = normalizeWorkspaceCreatorProvenance(previous)
  const right = normalizeWorkspaceCreatorProvenance(next)
  if (left === right) {
    return true
  }
  if (!left || !right || left.kind !== right.kind) {
    return false
  }
  return (
    left.kind !== 'paired-device' ||
    (right.kind === 'paired-device' && left.deviceId === right.deviceId)
  )
}

/** Row fields that can change lineage edges or whether a descendant is shown (isUnread and stamps cannot). */
function sameLineageVisibilityRow(previous: LineageRow, next: LineageRow): boolean {
  return (
    previous === next ||
    (previous.id === next.id &&
      previous.repoId === next.repoId &&
      previous.hostId === next.hostId &&
      previous.runtimeOwnerEnvironmentId === next.runtimeOwnerEnvironmentId &&
      previous.instanceId === next.instanceId &&
      previous.isArchived === next.isArchived &&
      isWorktreeRetiredByRemoval(previous) === isWorktreeRetiredByRemoval(next) &&
      sameCreatorProvenance(previous.creatorProvenance, next.creatorProvenance) &&
      previous.lineage === next.lineage &&
      previous.workspaceLineage === next.workspaceLineage)
  )
}

export function sameBucketLineageVisibility(
  previous: readonly Worktree[] | undefined,
  next: readonly Worktree[]
): boolean {
  if (previous === next) {
    return true
  }
  if (!previous) {
    return next.length === 0
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let index = 0; index < next.length; index += 1) {
    if (!sameLineageVisibilityRow(previous[index]!, next[index]!)) {
      return false
    }
  }
  return true
}

function sameLineageFolderRow(previous: FolderWorkspace, next: FolderWorkspace): boolean {
  return (
    previous === next ||
    (previous.id === next.id &&
      previous.projectGroupId === next.projectGroupId &&
      previous.executionHostId === next.executionHostId &&
      previous.connectionId === next.connectionId &&
      previous.isArchived === next.isArchived &&
      sameCreatorProvenance(previous.creatorProvenance, next.creatorProvenance))
  )
}

export function sameFolderLineageVisibility(
  previous: readonly FolderWorkspace[] | undefined,
  next: readonly FolderWorkspace[] | undefined
): boolean {
  if (previous === next) {
    return true
  }
  if (!previous || !next) {
    return (previous?.length ?? 0) === 0 && (next?.length ?? 0) === 0
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let index = 0; index < next.length; index += 1) {
    if (!sameLineageFolderRow(previous[index]!, next[index]!)) {
      return false
    }
  }
  return true
}

function runtimeStatusLineageKey(
  entry: RuntimeEnvironmentStatus | undefined
): string | null | undefined {
  if (!entry) {
    return undefined
  }
  if (isRuntimeHostContactRevoked(entry)) {
    return null
  }
  return lastVerifiedRuntimeStatus(entry)?.hostDescriptor?.installationId ?? ''
}

/** True when every runtime environment keeps its revocation state and installation identity. */
export function sameRuntimeStatusLineage(
  previous: ReadonlyMap<string, RuntimeEnvironmentStatus>,
  next: ReadonlyMap<string, RuntimeEnvironmentStatus>
): boolean {
  if (previous === next) {
    return true
  }
  const changes = readRecordChanges(next, previous)
  if (changes?.kind === 'addressed') {
    for (const environmentId of changes.keys) {
      if (
        runtimeStatusLineageKey(previous.get(environmentId)) !==
        runtimeStatusLineageKey(next.get(environmentId))
      ) {
        return false
      }
    }
    return true
  }
  if (previous.size !== next.size) {
    return false
  }
  for (const [environmentId, entry] of next) {
    if (
      !previous.has(environmentId) ||
      runtimeStatusLineageKey(previous.get(environmentId)) !== runtimeStatusLineageKey(entry)
    ) {
      return false
    }
  }
  return true
}

export function sameHiddenUnread(
  previous: readonly Worktree[],
  next: readonly Worktree[]
): boolean {
  if (previous === next) {
    return true
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let index = 0; index < next.length; index += 1) {
    if (getWorktreeHostIdentity(previous[index]!) !== getWorktreeHostIdentity(next[index]!)) {
      return false
    }
  }
  return true
}

export type LineageInvalidationState = {
  worktreeLineageById: unknown
  crossStoreLineageByStoreKey: unknown
  workspaceLineageByChildKey: unknown
  ownLineageInstallationId: unknown
  removedRuntimeEnvironmentIds: unknown
  // The sidebar's optimistic drag overlay is a lineage input too (CrossStoreLineageInputs).
  pendingSidebarParents: unknown
  runtimeStatusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
}

export function isLineageMetadataInvalidated(
  previous: LineageInvalidationState,
  next: LineageInvalidationState,
  previousFolders: readonly FolderWorkspace[] | undefined,
  nextFolders: readonly FolderWorkspace[] | undefined
): boolean {
  return (
    previous.worktreeLineageById !== next.worktreeLineageById ||
    previous.crossStoreLineageByStoreKey !== next.crossStoreLineageByStoreKey ||
    previous.workspaceLineageByChildKey !== next.workspaceLineageByChildKey ||
    previous.ownLineageInstallationId !== next.ownLineageInstallationId ||
    previous.removedRuntimeEnvironmentIds !== next.removedRuntimeEnvironmentIds ||
    previous.pendingSidebarParents !== next.pendingSidebarParents ||
    (previous.runtimeStatusByEnvironmentId !== next.runtimeStatusByEnvironmentId &&
      !sameRuntimeStatusLineage(
        previous.runtimeStatusByEnvironmentId,
        next.runtimeStatusByEnvironmentId
      )) ||
    (previousFolders !== nextFolders && !sameFolderLineageVisibility(previousFolders, nextFolders))
  )
}
