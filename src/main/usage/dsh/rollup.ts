import { readDshUsageSources } from '../../dsh-usage/scanner'
import type { DshUsagePersistedFile } from '../../dsh-usage/types'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import { createUsageEventAggregation } from '../rollups/usage-event-aggregation'
import type { UsageAttributedEventFields } from '../rollups/usage-rollup-records'
import { attributeUsageEvent } from '../worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../worktree-attribution/usage-worktree-resolver'
import type { DshUsageMetric } from './types'

const aggregation = createUsageEventAggregation<
  UsageAttributedEventFields & DshUsageMetric,
  DshUsageMetric
>({
  metric: {
    empty: () => ({ cacheCreationTokens: 0 }),
    fromEvent: ({ cacheCreationTokens }) => ({ cacheCreationTokens }),
    fold: (target, source) => {
      target.cacheCreationTokens += source.cacheCreationTokens
    }
  },
  cloneSessionForMerge: (session) => structuredClone(session)
})

export async function scanDshUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previous: DshUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionsDir?: string
) {
  const processedFiles = await readDshUsageSources(previous, onFilesScanned, sessionsDir)
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  const accumulator = aggregation.createAccumulator()
  const ownedEventKeys = new Set<string>()
  // Replaying cached metadata in creation order lets surviving forks reclaim deleted owners.
  const ordered = [...processedFiles].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  for (const { sessionId, cwd, events } of ordered) {
    for (const event of events) {
      if (ownedEventKeys.has(event.eventKey)) {
        continue
      }
      ownedEventKeys.add(event.eventKey)
      // Shared additive rollups use zero for absent metrics. DSH exposes no reasoning field.
      const attributed = attributeUsageEvent(
        { ...event, sessionId, cwd, reasoningOutputTokens: 0 },
        resolveWorktree
      )
      if (attributed) {
        accumulator.add(attributed)
      }
    }
  }
  return { processedFiles, ...accumulator.finalize() }
}
