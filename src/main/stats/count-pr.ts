import type { StatsCollector } from './collector'

export type PRStatsSink = Pick<StatsCollector, 'hasCountedPR' | 'record'>

/** Counts a pull request once, however many places find or create it. */
export function countPR(
  stats: PRStatsSink,
  repoId: string,
  pr: { number: number; url: string }
): void {
  if (stats.hasCountedPR(pr.url)) {
    return
  }
  stats.record({
    type: 'pr_created',
    at: Date.now(),
    repoId,
    meta: { prNumber: pr.number, prUrl: pr.url }
  })
}
