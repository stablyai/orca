import { resolve } from 'node:path'
import type { PRSnapshotReply } from '../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '../../shared/repository/repo-types'
import { addPRRefreshOutcomeObserverLazy } from '../github/pull-requests/refresh/pr-refresh-runtime-hooks'
import type { StatsCollector } from './collector'

type PRStatsSink = Pick<StatsCollector, 'hasCountedPR' | 'record'>

export function recordFoundPRStats(
  stats: PRStatsSink,
  repo: Pick<Repo, 'id'>,
  outcome: PRSnapshotReply
): void {
  if ('kind' in outcome && outcome.kind === 'found' && !stats.hasCountedPR(outcome.pr.url)) {
    stats.record({
      type: 'pr_created',
      at: Date.now(),
      repoId: repo.id,
      meta: { prNumber: outcome.pr.number, prUrl: outcome.pr.url }
    })
  }
}

/** Counts background PR discoveries in registered repos on both desktop and headless orcad hosts. */
export function feedPRRefreshStats(
  stats: PRStatsSink,
  getRepos: () => readonly Repo[]
): () => void {
  return addPRRefreshOutcomeObserverLazy((candidate, outcome) => {
    const repos = getRepos()
    const repo =
      repos.find((entry) => entry.id === candidate.repoId) ??
      repos.find((entry) => resolve(entry.path) === resolve(candidate.repoPath))
    if (repo) {
      recordFoundPRStats(stats, repo, outcome)
    }
  })
}
