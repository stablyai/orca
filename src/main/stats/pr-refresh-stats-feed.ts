import { resolve } from 'node:path'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PRSnapshotReply } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '#shared/repository/repo-types'
import { addPRRefreshOutcomeObserver } from '../github/pull-requests/refresh/pr-refresh-coordinator'
import { countPR, type PRStatsSink } from './count-pr'

function uncountedPR(stats: PRStatsSink, outcome: PRSnapshotReply): PRInfo | null {
  return 'kind' in outcome && outcome.kind === 'found' && !stats.hasCountedPR(outcome.pr.url)
    ? outcome.pr
    : null
}

export function recordFoundPRStats(
  stats: PRStatsSink,
  repo: Pick<Repo, 'id'>,
  outcome: PRSnapshotReply
): void {
  if ('kind' in outcome && outcome.kind === 'found') {
    countPR(stats, repo.id, outcome.pr)
  }
}

/** Counts background PR discoveries in registered repos on both desktop and headless orcad hosts. */
export function feedPRRefreshStats(
  stats: PRStatsSink,
  getRepos: () => readonly Repo[]
): () => void {
  return addPRRefreshOutcomeObserver((candidate, outcome) => {
    const pr = uncountedPR(stats, outcome)
    if (!pr) {
      return
    }
    const repos = getRepos()
    let repo = repos.find((entry) => entry.id === candidate.repoId)
    if (!repo) {
      const repoPath = resolve(candidate.repoPath)
      repo = repos.find((entry) => resolve(entry.path) === repoPath)
    }
    if (repo) {
      countPR(stats, repo.id, pr)
    }
  })
}
