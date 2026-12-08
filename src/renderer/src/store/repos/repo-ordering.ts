import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import {
  applyRepoOrder,
  canonicalProjectOrdersEqual,
  extractCanonicalProjectOrderKeys,
  mergeCanonicalProjectOrder,
  normalizeCanonicalProjectOrder
} from '../../../../shared/project-order-file/canonical-project-order'
import { splitRepoReorderByHost } from './repo-reorder-host-split'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RepoSlice } from './repo-state'

export function createRepoOrderingActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'setActiveRepo' | 'reorderRepos' | 'applyCanonicalProjectOrderState'> {
  return {
    setActiveRepo: (projectId) => set({ activeRepoId: projectId }),

    applyCanonicalProjectOrderState: (fileState) => {
      const nextCanonical = fileState.exists
        ? normalizeCanonicalProjectOrder(fileState.projects)
        : []
      let manualOrderToPersist: ReturnType<typeof getManualRepoOrder> | null = null
      set((s) => {
        const nextRepos = applyRepoOrder(s.repos, s.manualRepoOrder, nextCanonical)
        const canonicalUnchanged = canonicalProjectOrdersEqual(
          s.canonicalProjectOrder,
          nextCanonical
        )
        if (canonicalUnchanged && nextRepos === s.repos) {
          return s
        }
        if (nextRepos !== s.repos) {
          manualOrderToPersist = getManualRepoOrder(nextRepos)
          return {
            canonicalProjectOrder: nextCanonical,
            repos: nextRepos,
            manualRepoOrder: manualOrderToPersist
          }
        }
        return { canonicalProjectOrder: nextCanonical }
      })
      if (manualOrderToPersist) {
        void window.api.ui.set({ manualRepoOrder: manualOrderToPersist })
      }
    },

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
      const canonicalKeys = extractCanonicalProjectOrderKeys(next)
      const previousCanonical = get().canonicalProjectOrder
      const optimisticCanonical =
        previousCanonical.length > 0
          ? mergeCanonicalProjectOrder(previousCanonical, canonicalKeys)
          : previousCanonical
      set({
        repos: next,
        manualRepoOrder,
        ...(optimisticCanonical === previousCanonical
          ? {}
          : { canonicalProjectOrder: optimisticCanonical }),
        folderWorkspacePathStatuses: {}
      })
      try {
        // Why: each host persists only its own repos and rejects non-permutations; dispatch one per-host permutation per owner.
        const groups = splitRepoReorderByHost(orderedIds, next, get().settings)
        const recordFilePromise =
          window.api.repos.recordProjectOrderFile?.({ orderedKeys: canonicalKeys }) ??
          Promise.resolve(null)
        const [results, , recordedFile] = await Promise.all([
          Promise.all(
            groups.map(async (group) => {
              const parsed = parseExecutionHostId(group.hostId)
              const target =
                parsed?.kind === 'runtime'
                  ? ({ kind: 'environment', environmentId: parsed.environmentId } as const)
                  : ({ kind: 'local' } as const)
              return target.kind === 'local'
                ? window.api.repos.reorderForHost({
                    hostId: group.hostId,
                    orderedIds: group.orderedIds
                  })
                : callRuntimeRpc<{ status: 'applied' | 'rejected' }>(
                    target,
                    'repo.reorder',
                    { orderedIds: group.orderedIds },
                    { timeoutMs: 15_000 }
                  )
            })
          ),
          // Why: servers only persist local permutations; the desktop profile owns cross-host order after a cold load.
          window.api.ui.set({ manualRepoOrder }),
          recordFilePromise.catch(() => null)
        ])
        if (recordedFile) {
          const nextCanonical = recordedFile.exists
            ? normalizeCanonicalProjectOrder(recordedFile.projects)
            : []
          set((s) =>
            canonicalProjectOrdersEqual(s.canonicalProjectOrder, nextCanonical)
              ? s
              : { canonicalProjectOrder: nextCanonical }
          )
        }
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
