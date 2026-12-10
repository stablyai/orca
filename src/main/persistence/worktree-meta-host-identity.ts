import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { worktreeMetaIdentityKey } from '../../shared/worktree/identity'

type IdentityMeta = Pick<WorktreeMeta, 'instanceId' | 'hostId' | 'priorWorktreeIds'>

/** The metadata reads a host-qualified identity lookup needs; real Stores provide both. */
export type WorktreeMetaIdentitySource = {
  getWorktreeMeta: (worktreeId: string) => IdentityMeta | undefined
  getWorktreeMetaForHost?: (worktreeId: string, hostId: ExecutionHostId) => IdentityMeta | undefined
}

function priorPathsFromWorktreeIds(priorWorktreeIds: readonly string[] | undefined): string[] {
  if (!priorWorktreeIds?.length) {
    return []
  }
  const seen = new Set<string>()
  for (const id of priorWorktreeIds) {
    const path = splitWorktreeId(id)?.worktreePath
    if (path) {
      seen.add(path)
    }
  }
  return [...seen]
}

/**
 * The identity key of `worktreeId` on `hostId`, from that host's metadata row only: a same-id
 * row of another host never lends its identity. Without a host, the row's own stamped host
 * decides, as removal does.
 */
export function worktreeHostIdentity(
  store: WorktreeMetaIdentitySource | null | undefined,
  worktreeId: string,
  hostId?: ExecutionHostId | null
): { identityKey?: string; hostId?: ExecutionHostId; priorPaths?: string[] } {
  const owner = hostId ?? store?.getWorktreeMeta(worktreeId)?.hostId
  if (!store || !owner) {
    return {}
  }
  const meta = store.getWorktreeMetaForHost
    ? store.getWorktreeMetaForHost(worktreeId, owner)
    : store.getWorktreeMeta(worktreeId)
  const identityKey = meta?.hostId === owner ? worktreeMetaIdentityKey(worktreeId, meta) : undefined
  const metaMatchesOwner =
    meta !== undefined &&
    (meta.hostId === owner || (owner === LOCAL_EXECUTION_HOST_ID && meta.hostId === undefined))
  const priorPaths = metaMatchesOwner ? priorPathsFromWorktreeIds(meta.priorWorktreeIds) : []
  return {
    ...(identityKey ? { identityKey } : {}),
    hostId: owner,
    ...(priorPaths.length > 0 ? { priorPaths } : {})
  }
}
