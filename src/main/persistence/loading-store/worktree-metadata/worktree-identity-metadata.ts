import { notifyWorkspaceOwnershipGone } from '../../window-ownership-item-gone'
import type { WorkspaceAttachmentMutation } from '../../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../../../../shared/file-review/diff-comment-mutation'
import { randomUUID } from 'node:crypto'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'

import {
  type WriteSchedulingOperations,
  scheduleSave,
  withUnreadStateHint,
  workspaceLinkWriteOptions
} from '../profile-writing/write-scheduling'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import { worktreeMetaHostFor } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import { resolveAliasIdentityKey } from './worktree-identity-alias'
export {
  pruneUnreferencedWorktreeIdentityMeta,
  removeWorktreeMetadataForHost,
  removeWorktreeMetadataForTargets
} from './worktree-identity-metadata-removal'

type MetadataRuntime = Pick<StoreRuntimeState, 'state'> &
  Partial<Pick<StoreRuntimeState, 'worktreeMetaWriteListeners'>>

function notifyWorktreeMetaListeners(
  runtime: MetadataRuntime,
  event: {
    worktreeId: string
    hostId: ExecutionHostId
    previous: WorktreeMeta | undefined
    next: WorktreeMeta
  }
): void {
  for (const listener of runtime.worktreeMetaWriteListeners ?? []) {
    try {
      listener(event)
    } catch (error) {
      // The row is already written; an observer's failure must not report the write as failed.
      console.error('[worktree-meta] write listener failed:', error)
    }
  }
}

function findMigratedIdentityMeta(
  state: PersistedState,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  alias: string
): WorktreeMeta | undefined {
  const aliases = state.worktreeIdentityAliases?.[alias]
  if (!aliases || aliases.length !== 1) {
    return undefined
  }
  const key = aliases[0]
  const identityMeta = state.worktreeMetaByIdentity?.[key]
  if (!identityMeta) {
    return undefined
  }
  const legacy = state.worktreeMeta[worktreeId]
  if (!legacy || (legacy.hostId !== undefined && legacy.hostId !== executionHostId)) {
    return identityMeta
  }
  return legacy.hostId === executionHostId &&
    legacy.instanceId !== undefined &&
    legacy.instanceId === identityMeta.instanceId &&
    identityMeta.hostId === executionHostId &&
    key ===
      canonicalWorktreeIdentity({ worktreeId, executionHostId, instanceId: legacy.instanceId })
    ? identityMeta
    : undefined
}

function migrateLegacyWorktreeMetadata(
  state: PersistedState,
  worktreeId: string,
  executionHostId: ExecutionHostId
): boolean {
  const meta = state.worktreeMeta[worktreeId]
  if (!meta || (meta.hostId !== undefined && meta.hostId !== executionHostId)) {
    return false
  }
  const alias = composeWorktreeHostIdentity(executionHostId, worktreeId)
  if (findMigratedIdentityMeta(state, worktreeId, executionHostId, alias)) {
    return false
  }
  const existingAliases = state.worktreeIdentityAliases?.[alias]
  state.worktreeMetaByIdentity ??= {}
  state.worktreeIdentityAliases ??= {}
  let changed = false
  const instanceId = meta.instanceId ?? randomUUID()
  // Replace immutably and share the row reference with worktreeMetaByIdentity so alias projection
  // can use reference equality instead of isDeepStrictEqual on every save.
  let migratedMeta = meta
  if (!meta.instanceId || !meta.hostId) {
    migratedMeta = {
      ...meta,
      instanceId,
      hostId: meta.hostId ?? executionHostId
    }
    state.worktreeMeta[worktreeId] = migratedMeta
    changed = true
  }
  const identityKey = canonicalWorktreeIdentity({
    worktreeId,
    executionHostId,
    instanceId
  })
  if (!state.worktreeMetaByIdentity[identityKey]) {
    state.worktreeMetaByIdentity[identityKey] = migratedMeta
    changed = true
  }
  const aliases = existingAliases ?? []
  if (aliases.length === 0) {
    state.worktreeIdentityAliases[alias] = [identityKey]
    changed = true
  }
  return changed
}

/** Migrate only this host's locator alias; local moves cannot rewrite another host's paths. */
export function migrateWorktreeMetadataLocator(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string,
  executionHostId: ExecutionHostId
): boolean {
  if (oldWorktreeId === newWorktreeId) {
    return false
  }
  const oldAlias = composeWorktreeHostIdentity(executionHostId, oldWorktreeId)
  const identityKeys = state.worktreeIdentityAliases?.[oldAlias]
  if (!identityKeys || identityKeys.length === 0) {
    return false
  }
  const newAlias = composeWorktreeHostIdentity(executionHostId, newWorktreeId)
  state.worktreeIdentityAliases ??= {}
  // Keep the source on destination collision rather than losing metadata or making both unreadable.
  if ((state.worktreeIdentityAliases[newAlias] ?? []).length > 0) {
    return false
  }
  state.worktreeIdentityAliases[newAlias] = [...identityKeys]
  delete state.worktreeIdentityAliases[oldAlias]
  return true
}
/** Read-only O(1) host-scoped metadata lookup: never migrates legacy rows or schedules a save. */
export function peekWorktreeMetaForHost(
  runtime: MetadataRuntime,
  worktreeId: string,
  requestedHostId: ExecutionHostId
): WorktreeMeta | undefined {
  const state = runtime.state
  const executionHostId = worktreeMetaHostFor(worktreeId, requestedHostId)
  const alias = composeWorktreeHostIdentity(executionHostId, worktreeId)
  const identityKey = resolveAliasIdentityKey(state, alias)
  if (identityKey) {
    return state.worktreeMetaByIdentity?.[identityKey]
  }
  const legacy = state.worktreeMeta[worktreeId]
  return !legacy?.hostId || legacy.hostId === executionHostId ? legacy : undefined
}

export function getWorktreeMetaForHost(
  runtime: MetadataRuntime,
  scheduling: WriteSchedulingOperations,
  worktreeId: string,
  requestedHostId: ExecutionHostId
): WorktreeMeta | undefined {
  const state = runtime.state
  const executionHostId = worktreeMetaHostFor(worktreeId, requestedHostId)
  const alias = composeWorktreeHostIdentity(executionHostId, worktreeId)
  const migrated = findMigratedIdentityMeta(state, worktreeId, executionHostId, alias)
  if (migrated) {
    return migrated
  }
  const beforeLegacy = state.worktreeMeta[worktreeId]
  const changed = migrateLegacyWorktreeMetadata(state, worktreeId, executionHostId)
  const identityKey = resolveAliasIdentityKey(state, alias)
  const resolved = identityKey
    ? state.worktreeMetaByIdentity?.[identityKey]
    : !state.worktreeMeta[worktreeId]?.hostId ||
        state.worktreeMeta[worktreeId]?.hostId === executionHostId
      ? state.worktreeMeta[worktreeId]
      : undefined
  if (changed) {
    scheduleSave(scheduling, WORKTREE_METADATA_DOMAINS, undefined, undefined, {
      preservesWorktreeMetaKeys: true
    })
    if (resolved && beforeLegacy?.instanceId !== resolved.instanceId) {
      notifyWorktreeMetaListeners(runtime, {
        worktreeId,
        hostId: executionHostId,
        previous: beforeLegacy,
        next: resolved
      })
    }
  }
  return resolved
}

export { getAllWorktreeMetaForHost } from './worktree-host-meta-projection'

export function setWorktreeMetaForHost(
  runtime: MetadataRuntime,
  scheduling: WriteSchedulingOperations,
  worktreeId: string,
  requestedHostId: ExecutionHostId,
  meta: Partial<WorktreeMeta> & WorkspaceAttachmentMutation & DiffCommentBaseMutation
): WorktreeMeta {
  const state = runtime.state
  const executionHostId = worktreeMetaHostFor(worktreeId, requestedHostId)
  const beforeLegacy = state.worktreeMeta[worktreeId]
  const migrated = migrateLegacyWorktreeMetadata(state, worktreeId, executionHostId)
  const alias = composeWorktreeHostIdentity(executionHostId, worktreeId)
  const identityKeys = state.worktreeIdentityAliases?.[alias] ?? []
  if (identityKeys.length > 1 && meta.instanceId === undefined) {
    // The refused write still migrated the legacy row; save it and tell observers.
    if (migrated) {
      scheduleSave(scheduling, WORKTREE_METADATA_DOMAINS, undefined, undefined, {
        preservesWorktreeMetaKeys: true
      })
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
  const singleWorkspaceUnmoved =
    !migrated &&
    identityKeys.length <= 1 &&
    (!existing?.hostId || existing.hostId === executionHostId)
  const linkWriteOptions = singleWorkspaceUnmoved
    ? workspaceLinkWriteOptions(
        {
          worktreeId,
          sshHostId: executionHostId === LOCAL_EXECUTION_HOST_ID ? null : executionHostId
        },
        'externalConversations' in meta ||
          existing?.externalConversations !== updated.externalConversations,
        updated.externalConversations
      )
    : undefined
  const baseWriteOptions =
    singleWorkspaceUnmoved && meta.instanceId === undefined
      ? withUnreadStateHint(linkWriteOptions, existing, updated)
      : linkWriteOptions
  scheduleSave(
    scheduling,
    WORKTREE_METADATA_DOMAINS,
    undefined,
    undefined,
    // A migrated, rehomed or adopted row can change what this or another locator reads.
    preservesWorktreeMetaKeys
      ? { ...baseWriteOptions, preservesWorktreeMetaKeys: true }
      : baseWriteOptions
  )
  const previousForListeners =
    migrated && beforeLegacy?.instanceId === undefined ? beforeLegacy : existing
  notifyWorktreeMetaListeners(runtime, {
    worktreeId,
    hostId: executionHostId,
    previous: previousForListeners,
    next: updated
  })
  if (meta.isArchived === true) {
    notifyWorkspaceOwnershipGone(executionHostId, worktreeId)
  }
  return updated
}
