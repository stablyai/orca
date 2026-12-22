import { randomUUID } from 'node:crypto'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'

export type MetadataRuntime = Pick<StoreRuntimeState, 'state'> &
  Partial<Pick<StoreRuntimeState, 'worktreeMetaWriteListeners'>>

export function notifyWorktreeMetaListeners(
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

export function findMigratedIdentityMeta(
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
