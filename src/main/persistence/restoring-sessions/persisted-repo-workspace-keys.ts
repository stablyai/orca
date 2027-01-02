import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { collectPersistedWorktreeIdsForSessionHydration } from '#shared/worktree/catalog/degraded-repo-worktree-validity'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { Store } from '../loading-store/store'

export const ownedByPairedHost = (hostId: string | null | undefined): boolean =>
  parseExecutionHostId(hostId)?.kind === 'runtime'

const persistedKeysByRepoCache = new WeakMap<WorkspaceSessionState, Map<string, string[]>>()

export function persistedKeysByRepoId(session: WorkspaceSessionState): Map<string, string[]> {
  let byRepo = persistedKeysByRepoCache.get(session)
  if (byRepo) {
    return byRepo
  }
  byRepo = new Map()
  for (const key of collectPersistedWorktreeIdsForSessionHydration(session)) {
    if (key === FLOATING_TERMINAL_WORKTREE_ID || parseWorkspaceKey(key)?.type === 'folder') {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(normalizeWorkspaceSessionKeyToWorkspaceId(key))
    const bucket = byRepo.get(repoId)
    if (bucket) {
      bucket.push(key)
    } else {
      byRepo.set(repoId, [key])
    }
  }
  persistedKeysByRepoCache.set(session, byRepo)
  return byRepo
}

export function forgetPersistedKeys(session: WorkspaceSessionState): void {
  persistedKeysByRepoCache.delete(session)
}

/** The repo's worktrees with saved tabs or files on hosts this process serves. */
export function persistedWorktreeIdsOfRepo(
  store: Partial<Pick<Store, 'getWorkspaceSession' | 'getAllWorkspaceSessionPartitionIds'>>,
  repoId: string
): string[] {
  return (store.getAllWorkspaceSessionPartitionIds?.() ?? []).flatMap((hostId) => {
    const session = ownedByPairedHost(hostId) ? undefined : store.getWorkspaceSession?.(hostId)
    return session
      ? (persistedKeysByRepoId(session).get(repoId) ?? []).map(
          normalizeWorkspaceSessionKeyToWorkspaceId
        )
      : []
  })
}
