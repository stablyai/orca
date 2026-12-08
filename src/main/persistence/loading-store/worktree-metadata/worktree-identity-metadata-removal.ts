import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

export function pruneUnreferencedWorktreeIdentityMeta(
  state: PersistedState,
  candidates?: ReadonlySet<string>
): boolean {
  const referenced = new Set(Object.values(state.worktreeIdentityAliases ?? {}).flat())
  let changed = false
  const identityKeys = candidates ?? Object.keys(state.worktreeMetaByIdentity ?? {})
  for (const identityKey of identityKeys) {
    if (
      Object.hasOwn(state.worktreeMetaByIdentity ?? {}, identityKey) &&
      !referenced.has(identityKey)
    ) {
      delete state.worktreeMetaByIdentity?.[identityKey]
      changed = true
    }
  }
  return changed
}

export function removeWorktreeMetadataForHost(
  state: PersistedState,
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): boolean {
  return removeWorktreeMetadataForTargets(state, [{ worktreeId, hostId: executionHostId }])
}

export function removeWorktreeMetadataForTargets(
  state: PersistedState,
  targets: readonly { worktreeId: string; hostId: ExecutionHostId | undefined }[]
): boolean {
  if (targets.length === 0) {
    return false
  }
  const removeAnyHostIds = new Set<string>()
  const hostsByWorktreeId = new Map<string, Set<ExecutionHostId>>()
  for (const target of targets) {
    if (target.hostId === undefined) {
      removeAnyHostIds.add(target.worktreeId)
      continue
    }
    let hosts = hostsByWorktreeId.get(target.worktreeId)
    if (!hosts) {
      hosts = new Set()
      hostsByWorktreeId.set(target.worktreeId, hosts)
    }
    hosts.add(target.hostId)
  }
  let changed = false
  for (const alias of Object.keys(state.worktreeIdentityAliases ?? {})) {
    const worktreeId = getWorktreeIdFromHostIdentity(alias)
    const aliasHost = getExecutionHostIdFromWorktreeHostIdentity(alias)
    if (
      !removeAnyHostIds.has(worktreeId) &&
      (aliasHost === undefined || !hostsByWorktreeId.get(worktreeId)?.has(aliasHost))
    ) {
      continue
    }
    delete state.worktreeIdentityAliases?.[alias]
    changed = true
  }
  return pruneUnreferencedWorktreeIdentityMeta(state) || changed
}
