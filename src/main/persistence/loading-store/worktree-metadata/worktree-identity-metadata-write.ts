import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import {
  invalidateLocalTaskFolderRootsIndex,
  invalidateWorktreeMetaStructureIndex
} from './worktree-meta-structure-index'
import { randomUUID } from 'node:crypto'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { worktreeMetaHostFor } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import { notifyWorkspaceOwnershipGone } from '../../window-ownership-item-gone'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import {
  type StateWriteOptions,
  type WriteSchedulingOperations,
  withUnreadStateHint,
  workspaceLinkWriteOptions
} from '../profile-writing/write-scheduling'
import { resolveAliasIdentityKey } from './worktree-identity-alias'
import {
  mergeWorktreeMetaForWrite,
  type WorktreeMetaUpdateInput
} from './worktree-meta-write-normalization'
import {
  migrateLegacyWorktreeMetadata,
  notifyWorktreeMetaListeners,
  type MetadataRuntime
} from './worktree-identity-metadata-migration'

type AppliedWorktreeMetaUpdate = {
  worktreeId: string
  executionHostId: ExecutionHostId
  existing: WorktreeMeta | undefined
  updated: WorktreeMeta
  meta: WorktreeMetaUpdateInput
  preservesWorktreeMetaKeys: boolean
  preservesTaskFolderRoots: boolean
  preservesExternalConversationLinks: boolean
  preservesUnreadState: boolean
  preservesWindowTitleFields: boolean
  options: StateWriteOptions | undefined
}

function changesCleanupState(existing: WorktreeMeta | undefined, updated: WorktreeMeta): boolean {
  return (
    existing?.isPinned !== updated.isPinned ||
    existing?.isArchived !== updated.isArchived ||
    existing?.instanceId !== updated.instanceId
  )
}

function applyWorktreeMetaUpdateForHost(
  runtime: MetadataRuntime,
  worktreeId: string,
  requestedHostId: ExecutionHostId,
  meta: WorktreeMetaUpdateInput,
  onAmbiguousMigrated?: () => void
): AppliedWorktreeMetaUpdate {
  const state = runtime.state
  const executionHostId = worktreeMetaHostFor(worktreeId, requestedHostId)
  const target = cleanupTarget(worktreeId, executionHostId)
  cleanupGate.assertWritable(target)
  const beforeLegacy = state.worktreeMeta[worktreeId]
  const migrated = migrateLegacyWorktreeMetadata(state, worktreeId, executionHostId)
  const alias = composeWorktreeHostIdentity(executionHostId, worktreeId)
  const identityKeys = state.worktreeIdentityAliases?.[alias] ?? []
  if (identityKeys.length > 1 && meta.instanceId === undefined) {
    if (migrated) {
      onAmbiguousMigrated?.()
      const migratedRow = state.worktreeMeta[worktreeId]
      if (migratedRow && beforeLegacy?.instanceId !== migratedRow.instanceId) {
        notifyWorktreeMetaListeners(runtime, {
          worktreeId,
          hostId: executionHostId,
          previous: beforeLegacy,
          next: migratedRow
        })
      }
    }
    throw new Error('Worktree identity is ambiguous for this host and locator.')
  }
  const existingIdentityKey = resolveAliasIdentityKey(state, alias)
  const existingIdentityMeta = existingIdentityKey
    ? state.worktreeMetaByIdentity?.[existingIdentityKey]
    : undefined
  const legacy = state.worktreeMeta[worktreeId]
  const existing =
    existingIdentityMeta ??
    (!legacy?.hostId || legacy.hostId === executionHostId ? legacy : undefined)
  // Explicit instance IDs rotate identity; otherwise preserve the existing incarnation.
  const instanceId = meta.instanceId ?? existing?.instanceId ?? randomUUID()
  const identityKey = canonicalWorktreeIdentity({ worktreeId, executionHostId, instanceId })
  const updated = mergeWorktreeMetaForWrite(existing, meta, {
    instanceId,
    hostId: executionHostId
  })
  if (changesCleanupState(existing, updated)) {
    cleanupGate.changed(target)
  }
  state.worktreeMetaByIdentity ??= {}
  state.worktreeIdentityAliases ??= {}
  if (existingIdentityKey && existingIdentityKey !== identityKey) {
    delete state.worktreeMetaByIdentity[existingIdentityKey]
  }
  state.worktreeMetaByIdentity[identityKey] = updated
  state.worktreeIdentityAliases[alias] = [identityKey]
  const hadLegacyKey = Object.hasOwn(state.worktreeMeta, worktreeId)
  // Only the first known host owns the legacy locator projection.
  if (!legacy || legacy.hostId === executionHostId) {
    state.worktreeMeta[worktreeId] = updated
  }
  const preservesWorktreeMetaKeys =
    hadLegacyKey || Boolean(legacy && legacy.hostId !== executionHostId)
  const afterLegacy = state.worktreeMeta[worktreeId]
  const preservesTaskFolderRoots =
    preservesWorktreeMetaKeys &&
    (beforeLegacy?.hostId ?? LOCAL_EXECUTION_HOST_ID) ===
      (afterLegacy?.hostId ?? LOCAL_EXECUTION_HOST_ID) &&
    beforeLegacy?.taskFolderRoot === afterLegacy?.taskFolderRoot
  const singleWorkspaceUnmoved =
    !migrated &&
    identityKeys.length <= 1 &&
    (!existing?.hostId || existing.hostId === executionHostId)
  const changedExternalConversations =
    'externalConversations' in meta ||
    existing?.externalConversations !== updated.externalConversations
  const linkWriteOptions = singleWorkspaceUnmoved
    ? workspaceLinkWriteOptions(
        {
          worktreeId,
          sshHostId: executionHostId === LOCAL_EXECUTION_HOST_ID ? null : executionHostId
        },
        changedExternalConversations,
        updated.externalConversations
      )
    : undefined
  const baseWriteOptions =
    singleWorkspaceUnmoved && meta.instanceId === undefined
      ? withUnreadStateHint(linkWriteOptions, existing, updated)
      : linkWriteOptions
  const preservesWindowTitleFields =
    singleWorkspaceUnmoved && (existing?.displayName ?? '') === (updated.displayName ?? '')
  const options: StateWriteOptions = {
    ...baseWriteOptions,
    ...(preservesWorktreeMetaKeys ? { preservesWorktreeMetaKeys: true } : {}),
    ...(preservesTaskFolderRoots ? { preservesTaskFolderRoots: true } : {}),
    ...(preservesWindowTitleFields ? { preservesWindowTitleFields: true } : {}),
    notifiesWorktreeMetaListeners: true
  }
  const previousForListeners =
    migrated && beforeLegacy?.instanceId === undefined ? beforeLegacy : existing
  return {
    worktreeId,
    executionHostId,
    existing: previousForListeners,
    updated,
    meta,
    preservesWorktreeMetaKeys,
    preservesTaskFolderRoots,
    preservesExternalConversationLinks: singleWorkspaceUnmoved && !changedExternalConversations,
    preservesUnreadState: Boolean(baseWriteOptions?.preservesUnreadState),
    preservesWindowTitleFields,
    options
  }
}

function notifyWorktreeMetaWrite(
  runtime: MetadataRuntime,
  applied: AppliedWorktreeMetaUpdate
): void {
  notifyWorktreeMetaListeners(runtime, {
    worktreeId: applied.worktreeId,
    hostId: applied.executionHostId,
    previous: applied.existing,
    next: applied.updated
  })
  if (applied.meta.isArchived === true) {
    notifyWorkspaceOwnershipGone(applied.executionHostId, applied.worktreeId)
  }
}

export function setWorktreeMetaForHost(
  runtime: MetadataRuntime,
  scheduling: WriteSchedulingOperations,
  worktreeId: string,
  requestedHostId: ExecutionHostId,
  meta: WorktreeMetaUpdateInput
): WorktreeMeta {
  const applied = applyWorktreeMetaUpdateForHost(runtime, worktreeId, requestedHostId, meta, () => {
    // The refused write still migrated the legacy row; save it and tell observers.
    scheduling.scheduleSave(WORKTREE_METADATA_DOMAINS, undefined, undefined, {
      preservesWorktreeMetaKeys: true
    })
  })
  // A migrated, rehomed or adopted row can change what this or another locator reads.
  scheduling.scheduleSave(WORKTREE_METADATA_DOMAINS, undefined, undefined, applied.options)
  notifyWorktreeMetaWrite(runtime, applied)
  return applied.updated
}

export function setWorktreeMetaBatchForHost(
  runtime: MetadataRuntime,
  scheduling: WriteSchedulingOperations,
  entries: readonly {
    worktreeId: string
    hostId: ExecutionHostId
    meta: WorktreeMetaUpdateInput
  }[]
): WorktreeMeta[] {
  if (entries.length === 0) {
    return []
  }
  if (entries.length === 1) {
    const only = entries[0]!
    return [setWorktreeMetaForHost(runtime, scheduling, only.worktreeId, only.hostId, only.meta)]
  }
  for (const entry of entries) {
    cleanupGate.assertWritable(
      cleanupTarget(entry.worktreeId, worktreeMetaHostFor(entry.worktreeId, entry.hostId))
    )
  }
  const applied: AppliedWorktreeMetaUpdate[] = []
  let migratedOnFailure = false
  let preservesWorktreeMetaKeys = true
  let preservesTaskFolderRoots = true
  let preservesExternalConversationLinks = true
  let preservesUnreadState = true
  let preservesWindowTitleFields = true
  try {
    for (const entry of entries) {
      const result = applyWorktreeMetaUpdateForHost(
        runtime,
        entry.worktreeId,
        entry.hostId,
        entry.meta,
        () => {
          migratedOnFailure = true
          // The refused row can notify metadata listeners before the batch reaches finally.
          if (!preservesWorktreeMetaKeys) {
            invalidateWorktreeMetaStructureIndex(runtime.state.worktreeMeta)
          } else {
            invalidateLocalTaskFolderRootsIndex(runtime.state.worktreeMeta)
          }
        }
      )
      applied.push(result)
      preservesTaskFolderRoots &&= result.preservesTaskFolderRoots
      if (!result.preservesWorktreeMetaKeys) {
        preservesWorktreeMetaKeys = false
      }
      if (!result.preservesExternalConversationLinks) {
        preservesExternalConversationLinks = false
      }
      if (!result.preservesUnreadState) {
        preservesUnreadState = false
      }
      if (!result.preservesWindowTitleFields) {
        preservesWindowTitleFields = false
      }
    }
  } finally {
    if (applied.length > 0 || migratedOnFailure) {
      // Partial failure: omit prior-row preservation flags so listeners conservatively rescan.
      const options: StateWriteOptions = migratedOnFailure
        ? { preservesWorktreeMetaKeys }
        : {
            ...(preservesWorktreeMetaKeys ? { preservesWorktreeMetaKeys: true } : {}),
            ...(applied.length === entries.length && preservesTaskFolderRoots
              ? { preservesTaskFolderRoots: true }
              : {}),
            ...(preservesExternalConversationLinks
              ? { preservesExternalConversationLinks: true }
              : {}),
            ...(preservesUnreadState ? { preservesUnreadState: true } : {}),
            ...(preservesWindowTitleFields ? { preservesWindowTitleFields: true } : {}),
            notifiesWorktreeMetaListeners: true
          }
      scheduling.scheduleSave(WORKTREE_METADATA_DOMAINS, undefined, undefined, options)
      for (const entry of applied) {
        notifyWorktreeMetaWrite(runtime, entry)
      }
    }
  }
  return applied.map((entry) => entry.updated)
}
