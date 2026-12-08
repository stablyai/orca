import { randomUUID } from 'node:crypto'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import { worktreeMetaHostFor } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import { resolveAliasIdentityKey } from './worktree-identity-alias'

export {
  pruneUnreferencedWorktreeIdentityMeta,
  removeWorktreeMetadataForHost,
  removeWorktreeMetadataForTargets
} from './worktree-identity-metadata-removal'
export { getAllWorktreeMetaForHost } from './worktree-host-meta-projection'
export {
  setWorktreeMetaBatchForHost,
  setWorktreeMetaForHost
} from './worktree-identity-metadata-write'

export type MetadataRuntime = Pick<StoreRuntimeState, 'state'> &
  Partial<Pick<StoreRuntimeState, 'worktreeMetaWriteListeners'>>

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

export function migrateLegacyWorktreeMetadata(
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
  const changed = migrateLegacyWorktreeMetadata(state, worktreeId, executionHostId)
  const identityKey = resolveAliasIdentityKey(state, alias)
  if (changed) {
    scheduleSave(scheduling, WORKTREE_METADATA_DOMAINS, undefined, undefined, {
      preservesWorktreeMetaKeys: true
    })
  }
  if (identityKey) {
    return state.worktreeMetaByIdentity?.[identityKey]
  }
  const legacy = state.worktreeMeta[worktreeId]
  return !legacy?.hostId || legacy.hostId === executionHostId ? legacy : undefined
}
