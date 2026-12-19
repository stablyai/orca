import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import { worktreeMetaHostFor } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import { resolveAliasIdentityKey } from './worktree-identity-alias'
import {
  findMigratedIdentityMeta,
  migrateLegacyWorktreeMetadata,
  notifyWorktreeMetaListeners,
  type MetadataRuntime
} from './worktree-identity-metadata-migration'

export {
  pruneUnreferencedWorktreeIdentityMeta,
  removeWorktreeMetadataForTargets
} from './worktree-identity-metadata-removal'
export {
  getAllWorktreeMetaForHost,
  listAllWorktreeMetaEntries,
  type WorktreeMetaHostEntry
} from './worktree-host-meta-projection'
export {
  setWorktreeMetaBatchForHost,
  setWorktreeMetaForHost
} from './worktree-identity-metadata-write'
export { migrateLegacyWorktreeMetadata, type MetadataRuntime }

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
  const byIdentity = state.worktreeMetaByIdentity
  if (byIdentity) {
    for (const identityKey of identityKeys) {
      const meta = byIdentity[identityKey]
      if (!meta) {
        continue
      }
      const prior = meta.priorWorktreeIds ?? []
      if (!prior.includes(oldWorktreeId)) {
        byIdentity[identityKey] = { ...meta, priorWorktreeIds: [...prior, oldWorktreeId] }
      }
    }
  }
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
