import type { Repo } from '../../../shared/repository/repo-types'
import { feedAgentSessionStats, type AgentStatusSource } from '../../stats/agent-session-stats-feed'
import { feedPRRefreshStats } from '../../stats/pr-refresh-stats-feed'
import { initStatsPath, StatsCollector } from '../../stats/collector'
import type { BackendServiceCleanup } from '../../backend/service-composition'

export function startOrcadStats(
  userDataPath: string,
  hooks: AgentStatusSource,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  repoSource?: { getRepos(): readonly Repo[] }
): StatsCollector {
  initStatsPath(userDataPath)
  const stats = new StatsCollector()
  // Reverse cleanup order stops feeds/RPC before the final stats flush.
  registerCleanup(() => stats.flushAsync())
  registerCleanup(feedAgentSessionStats(stats, hooks))
  if (repoSource) {
    registerCleanup(feedPRRefreshStats(stats, () => repoSource.getRepos()))
  }
  return stats
}
