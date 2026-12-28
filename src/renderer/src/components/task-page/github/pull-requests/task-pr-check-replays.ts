import type { TaskPageGroups } from '../../task-page-groups'
import { useMemo, useState } from 'react'
import type { PRCheckContract } from '@/lib/source-control/checks/pr-check-observation-contract'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStore } from '@/store/index'
import {
  getPRChecksCacheTtl,
  prChecksCacheSuffix,
  sourceScopedRepoCacheKey
} from '@/store/github/cache/cache-identity'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'

type PRCheckReplay = {
  contract: PRCheckContract
  patch: Partial<GitHubWorkItem>
  observedAt: number
  ttlMs: number
}

export type PRCheckReplays = Map<string, PRCheckReplay>

function readCachedPRChecksObservedAt(
  repoPath: string,
  repoId: string,
  item: Pick<GitHubWorkItem, 'number' | 'headSha' | 'prRepo'>,
  sourceContext: TaskSourceContext | null
): number | undefined {
  const { checksCache } = useAppStore.getState()
  // A GitHub task source scopes the key by itself, so fetchPRChecks' repo-owner inputs do not apply.
  const key = (sha?: string) =>
    sourceScopedRepoCacheKey(
      repoPath,
      repoId,
      prChecksCacheSuffix(item.number, item.prRepo, sha),
      undefined,
      undefined,
      undefined,
      sourceContext,
      true
    )
  const cached = checksCache[key(item.headSha)] ?? (item.headSha ? checksCache[key()] : undefined)
  return cached && (!item.headSha || cached.headSha === item.headSha) ? cached.fetchedAt : undefined
}

/** Counts refreshes of the same query: a nonce bump with an unchanged search. */
function useSameQueryRefreshGeneration(refreshNonce: number, appliedSearch: string): number {
  const [seen, setSeen] = useState({ refreshNonce, appliedSearch, generation: 0 })
  if (seen.refreshNonce === refreshNonce && seen.appliedSearch === appliedSearch) {
    return seen.generation
  }
  const generation = seen.appliedSearch === appliedSearch ? seen.generation + 1 : seen.generation
  setSeen({ refreshNonce, appliedSearch, generation })
  return generation
}

/** A PR head's checks do not depend on the filter that listed it, so fresh reads outlive filter changes. */
export function useTaskPRCheckReplays(
  groups: Pick<TaskPageGroups, 'repoCatalog' | 'githubSearch' | 'githubLoad'>
): PRCheckReplays {
  const refreshGeneration = useSameQueryRefreshGeneration(
    groups.githubLoad.taskRefreshNonce,
    groups.githubSearch.appliedTaskSearch
  )
  return useMemo(
    () =>
      recomputeOn(
        [
          groups.githubLoad.selectedReposKey,
          groups.repoCatalog.workItemsInvalidationNonce,
          refreshGeneration
        ],
        () => new Map<string, PRCheckReplay>()
      ),
    [
      groups.githubLoad.selectedReposKey,
      groups.repoCatalog.workItemsInvalidationNonce,
      refreshGeneration
    ]
  )
}

export function readTaskPRCheckReplay(
  replays: PRCheckReplays,
  readKey: string
): Partial<GitHubWorkItem> | undefined {
  const replay = replays.get(readKey)
  return replay?.contract.current() && isReplayFresh(replay, Date.now()) ? replay.patch : undefined
}

function isReplayFresh(replay: PRCheckReplay, now: number): boolean {
  return now - replay.observedAt <= replay.ttlMs
}

export function recordTaskPRCheckReplay(
  replays: PRCheckReplays,
  readKey: string,
  read: {
    contract: PRCheckContract
    patch: Partial<GitHubWorkItem>
    checks: PRCheckDetail[] | undefined
    repoPath: string
    repoId: string
    item: Pick<GitHubWorkItem, 'number' | 'headSha' | 'prRepo'>
    sourceContext: TaskSourceContext | null
  }
): void {
  const now = Date.now()
  // Expired replays never patch again; dropping them bounds the map to reads within one TTL.
  for (const [key, replay] of replays) {
    if (!isReplayFresh(replay, now)) {
      replays.delete(key)
    }
  }
  const observedAt =
    (read.checks
      ? readCachedPRChecksObservedAt(read.repoPath, read.repoId, read.item, read.sourceContext)
      : undefined) ?? now
  replays.set(readKey, {
    contract: read.contract,
    patch: read.patch,
    observedAt,
    // An empty detail list gets the demand path's shorter TTL; checks may start late.
    ttlMs: getPRChecksCacheTtl(
      read.checks ? { data: read.checks, fetchedAt: observedAt } : undefined
    )
  })
}
