import { expect, it } from 'vitest'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { PRRefreshQueue } from './pr-refresh-queue'
import { PRRefreshRetryState } from './pr-refresh-retry-state'
import { PRWatchJobRunner, prWatchQueueKey, schedulePRWatchEntry } from './pr-refresh-watch-jobs'

const found: PRRefreshOutcome = {
  kind: 'found',
  fetchedAt: 10_000,
  pr: {
    number: 12,
    title: 'PR',
    url: 'https://github.com/example/orca/pull/12',
    updatedAt: '2026-01-01T00:00:00Z',
    state: 'open',
    checksStatus: 'pending',
    mergeable: 'MERGEABLE'
  }
}
const failure: PRRefreshOutcome = {
  kind: 'upstream-error',
  errorType: 'network',
  message: 'offline',
  fetchedAt: 10_000
}

it.each([found, failure])(
  'keeps the queued checkout when an older read returns $kind',
  (outcome) => {
    const queue = new PRRefreshQueue(() => {})
    const runner = new PRWatchJobRunner(queue, new PRRefreshRetryState(), { schedule: () => {} })
    runner.setHooks({ isWatched: () => true, readHeadChecks: async () => null })
    const job = { prKey: 'github.com/example/orca#12' }
    const key = prWatchQueueKey(job)
    const older: GitHubPRRefreshCandidate = {
      repoKind: 'git',
      repoId: 'orca',
      repoPath: '/repo',
      branch: 'feature',
      cacheKey: 'pr-watch::/repo/older::12'
    }
    const newer = { ...older, cacheKey: 'pr-watch::/repo/newer::12' }
    schedulePRWatchEntry(queue, job, older, 0, false)
    const inFlight = queue.get(key)!
    queue.delete(key)

    const dueAt = 1
    const plan = {
      kind: 'read',
      at: 0,
      pr: { state: 'open', checksStatus: 'pending', hasReview: true, selected: false }
    } as const
    schedulePRWatchEntry(queue, job, newer, dueAt, false, plan)
    runner.afterOutcome(inFlight, outcome)

    expect(queue.get(key)).toMatchObject({ candidate: newer, dueAt, watchPlan: plan })
  }
)
