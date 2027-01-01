import { readDshUsageSources } from '../../dsh-usage/scanner'
import type { DshUsageEvent, DshUsagePersistedFile } from '../../dsh-usage/types'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import { createUsageEventAggregation } from '../rollups/usage-event-aggregation'
import {
  usageDailyAggregateKey,
  type UsageAttributedEventFields
} from '../rollups/usage-rollup-records'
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

function eventKey(
  event: DshUsageEvent,
  sessionId: string,
  files: Map<string, DshUsagePersistedFile>
): string {
  if (event.eventId !== null) {
    return `id:${event.eventId}`
  }
  const time = Date.parse(event.timestamp)
  const visited = new Set<string>()
  let origin = sessionId
  while (!visited.has(origin)) {
    visited.add(origin)
    const file = files.get(origin)
    if (!file?.parentSession || file.createdAt === null || time >= file.createdAt) {
      break
    }
    // Even a missing ancestor identifies the prefix shared by its surviving descendants.
    origin = file.parentSession
  }
  return JSON.stringify([
    origin,
    event.ordinal,
    time,
    event.model,
    event.inputTokens,
    event.outputTokens,
    event.cachedInputTokens,
    event.cacheCreationTokens
  ])
}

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
  const files = new Map(processedFiles.map((file) => [file.sessionId, file]))
  const dailySessions = new Map<string, Set<string>>()
  // Replaying cached metadata in creation order lets surviving forks reclaim deleted owners.
  const ordered = [...processedFiles].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  for (const { sessionId, cwd, events } of ordered) {
    for (const event of events) {
      const key = eventKey(event, sessionId, files)
      if (ownedEventKeys.has(key)) {
        continue
      }
      ownedEventKeys.add(key)
      // Shared additive rollups use zero for absent metrics. DSH exposes no reasoning field.
      const attributed = attributeUsageEvent(
        { ...event, sessionId, cwd, reasoningOutputTokens: 0 },
        resolveWorktree
      )
      if (attributed) {
        accumulator.add(attributed)
        const dailyKey = usageDailyAggregateKey(attributed)
        const ids = dailySessions.get(dailyKey) ?? new Set<string>()
        ids.add(sessionId)
        dailySessions.set(dailyKey, ids)
      }
    }
  }
  const { sessions, dailyAggregates } = accumulator.finalize()
  return {
    processedFiles,
    sessions,
    dailyAggregates: dailyAggregates.map((row) => ({
      ...row,
      sessionIds: [...(dailySessions.get(usageDailyAggregateKey(row)) ?? [])]
    }))
  }
}
