import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import { createUsageEventAggregation } from '../rollups/usage-event-aggregation'
import type { UsageAttributedEventFields } from '../rollups/usage-rollup-records'
import { attributeUsageEvent } from '../worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../worktree-attribution/usage-worktree-resolver'
import type { GrokUsagePersistedFile } from '../../grok-usage/types'
import { scanGrokUsageFiles } from '../../grok-usage/scanner'
import type { GrokUsageMetric } from './types'
const aggregation = createUsageEventAggregation<
  UsageAttributedEventFields & GrokUsageMetric,
  GrokUsageMetric
>({
  metric: {
    empty: () => ({ cacheCreationTokens: 0 }),
    fromEvent: ({ cacheCreationTokens }) => ({ cacheCreationTokens }),
    fold(target, source) {
      target.cacheCreationTokens += source.cacheCreationTokens
    }
  },
  cloneSessionForMerge: (session) => structuredClone(session)
})

export async function scanGrokUsage(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: GrokUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionsDir?: string
) {
  const { processedFiles, owners } = await scanGrokUsageFiles(
    previousProcessedFiles,
    onFilesScanned,
    sessionsDir
  )
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  const accumulator = aggregation.createAccumulator()
  for (const [sessionId, file] of owners) {
    for (const turn of file.turns) {
      const event = attributeUsageEvent({ ...turn, sessionId, cwd: file.cwd }, resolveWorktree)
      if (event) {
        accumulator.add(event)
      }
    }
  }
  return { processedFiles, ...accumulator.finalize() }
}
