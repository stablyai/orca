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

function visibleAliasMeta(
  state: WorktreeMetaState,
  alias: string,
  host: ExecutionHostId
): WorktreeMeta | undefined {
  const key = resolveAliasIdentityKey(state, alias)
  const meta = key ? state.worktreeMetaByIdentity?.[key] : undefined
  return meta?.hostId && meta.hostId !== host ? undefined : meta
}

export function getAllWorktreeMetaForHost(
  runtime: { state: WorktreeMetaState },
  executionHostId: ExecutionHostId,
  repoId?: string
): Record<string, WorktreeMeta> {
  const { worktreeMeta, worktreeIdentityAliases: aliases } = runtime.state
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
    const meta = visibleAliasMeta(runtime.state, alias, executionHostId)
    if (!meta) {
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

export type PushTargetQuery = {
  hostId: ExecutionHostId
  repoId: string
  matches: (target: NonNullable<WorktreeMeta['pushTarget']>) => boolean
}

// A one-off prune must check every possible owner without building all host and repository indexes.
export function hasWorktreePushTarget(
  state: WorktreeMetaState,
  { hostId, repoId, matches }: PushTargetQuery
): boolean {
  const owns = (meta: WorktreeMeta | undefined) =>
    meta?.pushTarget && (!meta.hostId || meta.hostId === hostId) && matches(meta.pushTarget)
  const prefix = repoId + WORKTREE_ID_SEPARATOR
  for (const id in state.worktreeMeta) {
    if (
      matchesRepoId(id, repoId, prefix) &&
      Object.hasOwn(state.worktreeMeta, id) &&
      owns(state.worktreeMeta[id])
    ) {
      return true
    }
  }
  const aliases = state.worktreeIdentityAliases
  const exact = composeWorktreeHostIdentity(hostId, repoId)
  const aliasPrefix = exact + WORKTREE_ID_SEPARATOR
  for (const alias in aliases) {
    if (!matchesRepoId(alias, exact, aliasPrefix) || !Object.hasOwn(aliases, alias)) {
      continue
    }
    for (const key of aliases[alias]) {
      if (owns(state.worktreeMetaByIdentity?.[key])) {
        return true
      }
    }
  }
  return false
}

export function hasWorktreeConversationLinks(
  source: WorktreeMetaState,
  getHosts: () => ReadonlySet<ExecutionHostId>
): boolean {
  const { worktreeMeta, worktreeIdentityAliases: aliases, worktreeMetaByIdentity } = source
  const linked = (meta?: WorktreeMeta): boolean =>
    Array.isArray(meta?.externalConversations) && meta.externalConversations.length > 0
  let hosts: ReadonlySet<ExecutionHostId> | undefined
  for (const id in worktreeMeta) {
    if (!Object.hasOwn(worktreeMeta, id)) {
      continue
    }
    const meta = worktreeMeta[id]
    if (!linked(meta)) {
      continue
    }
    hosts ??= getHosts()
    // A hostless legacy link can survive on another host when a local alias shadows it.
    for (const host of meta.hostId ? [meta.hostId] : hosts) {
      if (!hosts.has(host) || (host !== LOCAL_EXECUTION_HOST_ID && isLocalOnlyWorktreeMetaId(id))) {
        continue
      }
      if (
        !aliases ||
        !id ||
        !visibleAliasMeta(source, composeWorktreeHostIdentity(host, id), host)
      ) {
        return true
      }
    }
  }
  if (aliases && worktreeMetaByIdentity) {
    for (const key in worktreeMetaByIdentity) {
      if (!Object.hasOwn(worktreeMetaByIdentity, key) || !linked(worktreeMetaByIdentity[key])) {
        continue
      }
      // Only aliases remain. Reuse projection to select visible identity winners.
      const state = { worktreeMeta: {}, worktreeIdentityAliases: aliases, worktreeMetaByIdentity }
      for (const host of hosts ?? getHosts()) {
        if (Object.values(getAllWorktreeMetaForHost({ state }, host)).some(linked)) {
          return true
        }
      }
      break
    }
  }
  return false
}
