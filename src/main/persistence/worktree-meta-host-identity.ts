import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { worktreeMetaIdentityKey } from '../../shared/worktree/identity'

type IdentityMeta = Pick<WorktreeMeta, 'instanceId' | 'hostId'> &
  Partial<Pick<WorktreeMeta, 'priorWorktreeIds' | 'archivedCheckout'>>

/** The metadata reads a host-qualified identity lookup needs; real Stores provide both. */
export type WorktreeMetaIdentitySource = {
  getWorktreeMeta: (worktreeId: string) => IdentityMeta | undefined
  getWorktreeMetaForHost?: (worktreeId: string, hostId: ExecutionHostId) => IdentityMeta | undefined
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
): { identityKey?: string; hostId?: ExecutionHostId } {
  const owner = hostId ?? store?.getWorktreeMeta(worktreeId)?.hostId
  if (!store || !owner) {
    return {}
  }
  const meta = store.getWorktreeMetaForHost
    ? store.getWorktreeMetaForHost(worktreeId, owner)
    : store.getWorktreeMeta(worktreeId)
  const identityKey = meta?.hostId === owner ? worktreeMetaIdentityKey(worktreeId, meta) : undefined
  return identityKey ? { identityKey, hostId: owner } : { hostId: owner }
}

/** Identity plus the row's prior paths for a `removed` event; `atPurge` also reports a row an archive keeps. */
export function removedWorktreeIdentity(
  store: WorktreeMetaIdentitySource | null | undefined,
  worktreeId: string,
  hostId?: ExecutionHostId | null,
  options?: { atPurge?: boolean }
): ReturnType<typeof worktreeHostIdentity> & { priorPaths?: string[]; isArchive?: true } {
  const identity = worktreeHostIdentity(store, worktreeId, hostId)
  const owner = identity.hostId
  const meta =
    owner && store?.getWorktreeMetaForHost
      ? store.getWorktreeMetaForHost(worktreeId, owner)
      : store?.getWorktreeMeta(worktreeId)
  if (
    !meta ||
    !(meta.hostId === owner || (owner === LOCAL_EXECUTION_HOST_ID && meta.hostId === undefined))
  ) {
    return identity
  }
  const priorPaths = [
    ...new Set(
      (meta.priorWorktreeIds ?? []).flatMap((id) => splitWorktreeId(id)?.worktreePath ?? [])
    )
  ]
  return {
    ...identity,
    ...(priorPaths.length > 0 ? { priorPaths } : {}),
    ...(options?.atPurge && meta.archivedCheckout ? { isArchive: true as const } : {})
  }
}
