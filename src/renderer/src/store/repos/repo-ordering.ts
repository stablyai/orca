import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import {
  applyRepoOrder,
  canonicalProjectOrdersEqual,
  extractCanonicalProjectOrderKeys,
  normalizeCanonicalProjectOrder
} from '../../../../shared/project-order-file/canonical-project-order'
import { splitRepoReorderByHost } from './repo-reorder-host-split'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RepoSlice } from './repo-state'

function resolveVisibleReposForFileOrder(
  nextRepos: readonly Repo[],
  visibleRepoIds: readonly string[] | undefined
): readonly Repo[] {
  if (!visibleRepoIds || visibleRepoIds.length === 0) {
    return nextRepos
  }
  const byId = new Map<string, Repo[]>()
  for (const repo of nextRepos) {
    const bucket = byId.get(repo.id)
    if (bucket) {
      bucket.push(repo)
    } else {
      byId.set(repo.id, [repo])
    }
  }
  const visible: Repo[] = []
  const seen = new Set<string>()
  for (const id of visibleRepoIds) {
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const rows = byId.get(id)
    if (rows) {
      visible.push(...rows)
    }
  }
  return visible.length > 0 ? visible : nextRepos
}

export function createRepoOrderingActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'setActiveRepo' | 'reorderRepos' | 'applyCanonicalProjectOrderState'> {
  let latestReorderGeneration = 0

  return {
    setActiveRepo: (projectId) => set({ activeRepoId: projectId }),

    applyCanonicalProjectOrderState: (fileState) => {
      const nextCanonical =
        fileState.status === 'ok' ? normalizeCanonicalProjectOrder(fileState.projects) : []
      const nextActive = fileState.exists && fileState.status === 'ok'
      set((s) => {
        if (fileState.revision < s.canonicalProjectOrderRevision) {
          return s
        }
        // Keep persisted manualRepoOrder untouched so offline-host entries and removal fallback stay intact.
        const nextRepos = applyRepoOrder(s.repos, s.manualRepoOrder, nextCanonical)
        const unchanged =
          s.canonicalProjectOrderActive === nextActive &&
          s.canonicalProjectOrderRevision === fileState.revision &&
          canonicalProjectOrdersEqual(s.canonicalProjectOrder, nextCanonical) &&
          nextRepos === s.repos
        if (unchanged) {
          return s
        }
        return {
          canonicalProjectOrder: nextCanonical,
          canonicalProjectOrderActive: nextActive,
          canonicalProjectOrderRevision: fileState.revision,
          ...(nextRepos === s.repos ? {} : { repos: nextRepos })
        }
      })
    },

    reorderRepos: async (orderedIds, options) => {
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
      const generation = ++latestReorderGeneration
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
          window.api.ui.set({ manualRepoOrder })
        ])
        if (generation !== latestReorderGeneration) {
          return
        }
        if (results.some((result) => result.status === 'rejected')) {
          await get().fetchReposForAllHosts()
          return
        }
        // Only write ~/.orca/project-order.json after hosts accept this drag and only when the opt-in file is active.
        if (get().canonicalProjectOrderActive && window.api.repos.recordProjectOrderFile) {
          const visibleRepos = resolveVisibleReposForFileOrder(next, options?.visibleRepoIds)
          const canonicalKeys = extractCanonicalProjectOrderKeys(visibleRepos)
          const recordedFile = await window.api.repos
            .recordProjectOrderFile({ orderedKeys: canonicalKeys })
            .catch(() => null)
          if (recordedFile && generation === latestReorderGeneration) {
            get().applyCanonicalProjectOrderState(recordedFile)
          }
        }
      } catch (err) {
        console.error('Failed to reorder repos:', err)
        if (generation === latestReorderGeneration) {
          await get().fetchReposForAllHosts()
        }
      }
    }
  }
}
