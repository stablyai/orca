import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import {
  canonicalProjectOrdersEqual,
  extractCanonicalProjectOrderKeys,
  normalizeCanonicalProjectOrder
} from '../../../../shared/project-order-file/canonical-project-order'
import { splitRepoReorderByHost } from './repo-reorder-host-split'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getRepoRowIdentity } from './repo-host-identity'
import {
  applyRepoOrderPreservingCurrentRef,
  captureBaseRepoOrderIdentities,
  restoreBaseRepoOrder
} from './repo-base-order'
import type { RepoSlice } from './repo-state'

function resolveVisibleReposForFileOrder(
  nextRepos: readonly Repo[],
  visibleRepoRowIdentities: readonly string[] | undefined
): readonly Repo[] {
  if (!visibleRepoRowIdentities || visibleRepoRowIdentities.length === 0) {
    return nextRepos
  }
  const visibleIdentitySet = new Set(visibleRepoRowIdentities)
  const visible = nextRepos.filter((repo) => visibleIdentitySet.has(getRepoRowIdentity(repo)))
  return visible.length > 0 ? visible : nextRepos
}

function sameStringArray(left: readonly string[] | undefined, right: readonly string[]): boolean {
  if (!left || left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

export function createRepoOrderingActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'setActiveRepo' | 'reorderRepos' | 'applyCanonicalProjectOrderState'> {
  let latestReorderGeneration = 0
  let latestAcceptedReorderGeneration = 0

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
        const baseOrderIdentities =
          s.baseRepoOrderIdentities.length > 0 || s.canonicalProjectOrder.length > 0
            ? s.baseRepoOrderIdentities
            : captureBaseRepoOrderIdentities(s.repos)
        const baseRepos = restoreBaseRepoOrder(s.repos, baseOrderIdentities)
        // Keep persisted manualRepoOrder untouched so offline-host entries and removal fallback stay intact.
        const nextRepos = applyRepoOrderPreservingCurrentRef(
          baseRepos,
          s.repos,
          s.manualRepoOrder,
          nextCanonical
        )
        const unchanged =
          s.canonicalProjectOrderActive === nextActive &&
          s.canonicalProjectOrderRevision === fileState.revision &&
          s.baseRepoOrderIdentities === baseOrderIdentities &&
          canonicalProjectOrdersEqual(s.canonicalProjectOrder, nextCanonical) &&
          nextRepos === s.repos
        if (unchanged) {
          return s
        }
        return {
          baseRepoOrderIdentities: baseOrderIdentities,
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
        baseRepoOrderIdentities: captureBaseRepoOrderIdentities(next),
        manualRepoOrder,
        folderWorkspacePathStatuses: {}
      })
      try {
        // Why: each host persists only its own repos and rejects non-permutations; only contact hosts whose own permutation changed so an unrelated offline host never blocks a local drag.
        const settings = get().settings
        const previousGroups = splitRepoReorderByHost(
          previous.map((repo) => repo.id),
          previous,
          settings
        )
        const previousOrderByHost = new Map(
          previousGroups.map((group) => [group.hostId, group.orderedIds])
        )
        const changedGroups = splitRepoReorderByHost(orderedIds, next, settings).filter(
          (group) => !sameStringArray(previousOrderByHost.get(group.hostId), group.orderedIds)
        )
        const visibleIdentitySet =
          options?.visibleRepoRowIdentities && options.visibleRepoRowIdentities.length > 0
            ? new Set(options.visibleRepoRowIdentities)
            : null
        const visibleOrderChangedHosts = new Set<string>()
        if (visibleIdentitySet) {
          const prevVisible = previous.filter((r) => visibleIdentitySet.has(getRepoRowIdentity(r)))
          const nextVisible = next.filter((r) => visibleIdentitySet.has(getRepoRowIdentity(r)))
          const prevVisibleByHost = new Map(
            splitRepoReorderByHost(
              prevVisible.map((r) => r.id),
              prevVisible,
              settings
            ).map((g) => [g.hostId, g.orderedIds])
          )
          for (const g of splitRepoReorderByHost(
            nextVisible.map((r) => r.id),
            nextVisible,
            settings
          )) {
            if (!sameStringArray(prevVisibleByHost.get(g.hostId), g.orderedIds)) {
              visibleOrderChangedHosts.add(g.hostId)
            }
          }
        }
        const webCanonicalKeys =
          isWebClientLocation() &&
          get().canonicalProjectOrderActive &&
          !window.api.repos.recordProjectOrderFile
            ? extractCanonicalProjectOrderKeys(
                resolveVisibleReposForFileOrder(next, options?.visibleRepoRowIdentities)
              )
            : undefined
        const [groupOutcomes] = await Promise.all([
          Promise.allSettled(
            changedGroups.map(async (group) => {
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
                    {
                      orderedIds: group.orderedIds,
                      ...(webCanonicalKeys ? { canonicalOrderedKeys: webCanonicalKeys } : {})
                    },
                    { timeoutMs: 15_000 }
                  )
            })
          ),
          // Why: servers only persist local permutations; the desktop profile owns cross-host order after a cold load.
          window.api.ui.set({ manualRepoOrder })
        ])
        let hostRejected = false
        for (let i = 0; i < groupOutcomes.length; i += 1) {
          const outcome = groupOutcomes[i]!
          const group = changedGroups[i]!
          if (outcome.status === 'fulfilled') {
            if (outcome.value.status === 'rejected') {
              hostRejected = true
            }
          } else {
            // An offline host whose visible order did not change (only a hidden twin sharing a bare repo id shifted) must not block local drag persistence.
            const onlyHiddenTwinShifted =
              visibleIdentitySet !== null && !visibleOrderChangedHosts.has(group.hostId)
            if (onlyHiddenTwinShifted) {
              console.warn(
                `Skipped unreachable host ${group.hostId} during hidden-twin reorder:`,
                outcome.reason
              )
            } else {
              throw outcome.reason
            }
          }
        }
        if (hostRejected) {
          if (generation === latestReorderGeneration) {
            await get().fetchReposForAllHosts()
          }
          return
        }
        // Only skip writing an accepted drag if a newer drag was ALREADY accepted by hosts.
        if (generation < latestAcceptedReorderGeneration) {
          return
        }
        latestAcceptedReorderGeneration = generation
        // Only write ~/.orca/project-order.json after hosts accept this drag and only when the opt-in file is active.
        if (get().canonicalProjectOrderActive && window.api.repos.recordProjectOrderFile) {
          const visibleRepos = resolveVisibleReposForFileOrder(
            next,
            options?.visibleRepoRowIdentities
          )
          const canonicalKeys = extractCanonicalProjectOrderKeys(visibleRepos)
          const recordedFile = await window.api.repos
            .recordProjectOrderFile({ orderedKeys: canonicalKeys })
            .catch(() => null)
          if (recordedFile) {
            // Rely on monotonic file revision rather than drag generation so a committed write still reconciles after a later rejected drag.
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
