import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WORKTREE_ID_SEPARATOR } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { isLocalOnlyWorktreeMetaId } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { resolveAliasIdentityKey } from './worktree-identity-alias'
import {
  getIndexedWorktreeIdentityAliases,
  getIndexedWorktreeMetaIdsForRepoPrefix
} from './worktree-meta-structure-index'

type WorktreeMetaState = Pick<
  PersistedState,
  'worktreeMeta' | 'worktreeMetaByIdentity' | 'worktreeIdentityAliases'
>

function matchesRepoId(worktreeId: string, repoId: string, repoPrefix: string): boolean {
  return worktreeId.startsWith(repoPrefix) || worktreeId === repoId
}

export function getAllWorktreeMetaForHost(
  runtime: { state: WorktreeMetaState },
  executionHostId: ExecutionHostId,
  repoId?: string
): Record<string, WorktreeMeta> {
  const { worktreeMeta, worktreeIdentityAliases: aliases, worktreeMetaByIdentity } = runtime.state
  const projected: Record<string, WorktreeMeta> = {}
  const isRemoteHost = executionHostId !== LOCAL_EXECUTION_HOST_ID
  const repoPrefix = repoId !== undefined ? `${repoId}${WORKTREE_ID_SEPARATOR}` : undefined
  const projectLegacy = (worktreeId: string): void => {
    if (isRemoteHost && isLocalOnlyWorktreeMetaId(worktreeId)) {
      return
    }
    const meta = worktreeMeta[worktreeId]
    if (meta && (!meta.hostId || meta.hostId === executionHostId)) {
      projected[worktreeId] = meta
    }
  }
  const indexedMetaIds =
    repoId !== undefined ? getIndexedWorktreeMetaIdsForRepoPrefix(worktreeMeta, repoId) : null
  if (indexedMetaIds !== null) {
    if (Object.hasOwn(worktreeMeta, repoId!)) {
      projectLegacy(repoId!)
    }
    for (const worktreeId of indexedMetaIds) {
      projectLegacy(worktreeId)
    }
  } else {
    for (const worktreeId in worktreeMeta) {
      if (
        !Object.hasOwn(worktreeMeta, worktreeId) ||
        (repoId !== undefined && !matchesRepoId(worktreeId, repoId, repoPrefix!))
      ) {
        continue
      }
      projectLegacy(worktreeId)
    }
  }
  if (!aliases) {
    return projected
  }
  const hostPrefix = composeWorktreeHostIdentity(executionHostId, '')
  const hostRepoPrefix = repoPrefix !== undefined ? `${hostPrefix}${repoPrefix}` : undefined
  const hostExactRepo = repoId !== undefined ? `${hostPrefix}${repoId}` : undefined
  const projectAlias = (alias: string): void => {
    const worktreeId = alias.slice(hostPrefix.length)
    if (!worktreeId || (isRemoteHost && isLocalOnlyWorktreeMetaId(worktreeId))) {
      return
    }
    const identityKey = resolveAliasIdentityKey(runtime.state, alias)
    const meta = identityKey ? worktreeMetaByIdentity?.[identityKey] : undefined
    if (!meta || (meta.hostId && meta.hostId !== executionHostId)) {
      return
    }
    projected[worktreeId] =
      meta.hostId === executionHostId ? meta : { ...meta, hostId: executionHostId }
  }
  const aliasIndex = getIndexedWorktreeIdentityAliases(aliases)
  if (aliasIndex !== null) {
    if (hostExactRepo !== undefined) {
      if (Object.hasOwn(aliases, hostExactRepo)) {
        projectAlias(hostExactRepo)
      }
      for (const alias of aliasIndex.byHostRepoPrefix.get(hostExactRepo) ?? []) {
        projectAlias(alias)
      }
    } else {
      for (const alias of aliasIndex.byHostId.get(executionHostId) ?? []) {
        projectAlias(alias)
      }
    }
  } else {
    for (const alias in aliases) {
      if (!Object.hasOwn(aliases, alias)) {
        continue
      }
      if (hostRepoPrefix !== undefined) {
        if (!alias.startsWith(hostRepoPrefix) && alias !== hostExactRepo) {
          continue
        }
      } else if (!alias.startsWith(hostPrefix)) {
        continue
      }
      projectAlias(alias)
    }
  }
  return projected
}

export type WorktreeMetaHostEntry = {
  worktreeId: string
  hostId: ExecutionHostId
  meta: WorktreeMeta
}

/** Single-pass scan over every persisted worktree metadata row across all hosts. */
export function listAllWorktreeMetaEntries(runtime: {
  state: WorktreeMetaState
}): WorktreeMetaHostEntry[] {
  const { worktreeMeta, worktreeIdentityAliases: aliases, worktreeMetaByIdentity } = runtime.state
  const entries: WorktreeMetaHostEntry[] = []
  const seen = new Set<string>()
  const push = (worktreeId: string, hostId: ExecutionHostId, meta: WorktreeMeta): void => {
    const key = `${hostId}\0${worktreeId}`
    if (worktreeId && !seen.has(key)) {
      seen.add(key)
      entries.push({ worktreeId, hostId, meta })
    }
  }
  if (aliases && worktreeMetaByIdentity) {
    for (const alias of Object.keys(aliases)) {
      const idKey = resolveAliasIdentityKey(runtime.state, alias)
      const meta = idKey ? worktreeMetaByIdentity[idKey] : undefined
      if (meta) {
        push(
          getWorktreeIdFromHostIdentity(alias),
          meta.hostId ??
            getExecutionHostIdFromWorktreeHostIdentity(alias) ??
            LOCAL_EXECUTION_HOST_ID,
          meta
        )
      }
    }
  }
  for (const worktreeId of Object.keys(worktreeMeta)) {
    const meta = worktreeMeta[worktreeId]
    if (meta) {
      push(worktreeId, meta.hostId ?? LOCAL_EXECUTION_HOST_ID, meta)
    }
  }
  return entries
}

export function hasWorktreeConversationLinks(
  source: WorktreeMetaState,
  getHosts: () => ReadonlySet<ExecutionHostId>
): boolean {
  const { worktreeMeta, worktreeMetaByIdentity, worktreeIdentityAliases } = source
  const linked = (meta: WorktreeMeta): boolean =>
    Array.isArray(meta?.externalConversations) && meta.externalConversations.length > 0
  const candidates: Record<string, WorktreeMeta> = Object.create(null)
  let found = false
  for (const id in worktreeMeta) {
    if (Object.hasOwn(worktreeMeta, id)) {
      const meta = worktreeMeta[id]
      if (linked(meta)) {
        candidates[id] = meta
        found = true
      }
    }
  }
  if (!found && worktreeMetaByIdentity && worktreeIdentityAliases) {
    for (const key in worktreeMetaByIdentity) {
      if (Object.hasOwn(worktreeMetaByIdentity, key) && linked(worktreeMetaByIdentity[key])) {
        found = true
        break
      }
    }
  }
  if (!found) {
    return false
  }
  // Keep all identity rows because an unlinked alias can shadow a linked legacy row.
  const state = { worktreeMeta: candidates, worktreeMetaByIdentity, worktreeIdentityAliases }
  for (const host of getHosts()) {
    if (Object.values(getAllWorktreeMetaForHost({ state }, host)).some(linked)) {
      return true
    }
  }
  return false
}
