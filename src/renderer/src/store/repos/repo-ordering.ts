import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import { splitRepoReorderByHost } from './repo-reorder-host-split'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import type { RepoSlice } from './repo-state'
import { beginRuntimeHostReorder } from './runtime-host-repo-order'

export function createRepoOrderingActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'setActiveRepo' | 'reorderRepos'> {
  return {
    setActiveRepo: (projectId) => set({ activeRepoId: projectId }),

    reorderRepos: async (orderedIds) => {
      // Optimistically apply the new order for instant sidebar update; resync only if main rejects (racing add/remove).
      const previous = get().repos
      const remainingById = new Map<string, { repos: Repo[]; nextIndex: number }>()
      for (const repo of previous) {
        const existing = remainingById.get(repo.id)
        if (existing) {
          existing.repos.push(repo)
        } else {
          remainingById.set(repo.id, { repos: [repo], nextIndex: 0 })
        }
      }
      const next: Repo[] = []
      for (const id of orderedIds) {
        const remaining = remainingById.get(id)
        const repo = remaining?.repos[remaining.nextIndex]
        if (remaining) {
          remaining.nextIndex += 1
        }
        if (repo) {
          next.push(repo)
        }
      }
      if (next.length !== previous.length) {
        // Caller passed a non-permutation — refuse to apply locally.
        return
      }
      const manualRepoOrder = getManualRepoOrder(next)
      set({
        repos: next,
        manualRepoOrder,
        folderWorkspacePathStatuses: {}
      })
      try {
        // Why: each host persists only its own repos and rejects non-permutations; dispatch one per-host permutation per owner.
        const groups = splitRepoReorderByHost(orderedIds, next, get().settings)
        const [results] = await Promise.all([
          Promise.all(
            groups.map(async (group) => {
              const parsed = parseExecutionHostId(group.hostId)
              const target =
                parsed?.kind === 'runtime'
                  ? ({ kind: 'environment', environmentId: parsed.environmentId } as const)
                  : ({ kind: 'local' } as const)
              if (target.kind === 'local') {
                return window.api.repos.reorderForHost({
                  hostId: group.hostId,
                  orderedIds: group.orderedIds
                })
              }
              // Why: until this server answers, its lists still carry the old order and must not undo the drag.
              const endReorder = beginRuntimeHostReorder(get, getRuntimeTargetHostId(target))
              try {
                return await callRuntimeRpc(
                  target,
                  'repo.reorder',
                  { orderedIds: group.orderedIds },
                  { timeoutMs: 15_000 }
                )
              } finally {
                if (endReorder()) {
                  void get().fetchRuntimeEnvironmentRepos(target.environmentId)
                }
              }
            })
          ),
          // Why: servers only persist local permutations; the desktop profile owns cross-host order after a cold load.
          window.api.ui.set({ manualRepoOrder })
        ])
        if (results.some((result) => result.status === 'rejected')) {
          await get().fetchReposForAllHosts()
        }
      } catch (err) {
        console.error('Failed to reorder repos:', err)
        await get().fetchReposForAllHosts()
      }
    }
  }
}
