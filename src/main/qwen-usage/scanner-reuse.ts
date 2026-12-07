import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { usageDailyAggregateKey } from '../usage/rollups/usage-rollup-records'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { projectQwenUsageOwnedKeysFromFile } from './qwen-usage-file-parse'
import type {
  QwenUsageAttributedEvent,
  QwenUsageDailyAggregate,
  QwenUsageMetric,
  QwenUsagePersistedFile,
  QwenUsageSession
} from './types'

/** Shared session/daily fold used by parse and scan merge paths. */
export const qwenUsageAggregation = createUsageEventAggregation<
  QwenUsageAttributedEvent,
  QwenUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

const { finalizeSessions, mergeSessions, mergeDailyAggregates, sortDailyAggregates } =
  qwenUsageAggregation

/** Merge a resumed append onto a previously persisted file projection. */
export function mergeFileProjections(
  previous: QwenUsagePersistedFile,
  appended: { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] }
): { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] } {
  const sessionsById = new Map<string, QwenUsageSession>()
  mergeSessions(sessionsById, previous.sessions)
  mergeSessions(sessionsById, appended.sessions)
  const dailyByKey = new Map<string, QwenUsageDailyAggregate>()
  mergeDailyAggregates(dailyByKey, previous.dailyAggregates)
  mergeDailyAggregates(dailyByKey, appended.dailyAggregates)
  return {
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}

type QwenUsageTokenTotals = {
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

function subtractTokenTotals(target: QwenUsageTokenTotals, source: QwenUsageTokenTotals): void {
  target.eventCount -= source.eventCount
  target.inputTokens -= source.inputTokens
  target.cachedInputTokens -= source.cachedInputTokens
  target.outputTokens -= source.outputTokens
  target.reasoningOutputTokens -= source.reasoningOutputTokens
  target.totalTokens -= source.totalTokens
}

function subtractBreakdown<
  T extends QwenUsageTokenTotals & { locationKey?: string; modelKey?: string }
>(target: T[], source: T[], keyFor: (entry: T) => string): void {
  for (const entry of source) {
    const existing = target.find((row) => keyFor(row) === keyFor(entry))
    if (existing) {
      subtractTokenTotals(existing, entry)
    }
  }
  target.splice(
    0,
    target.length,
    ...target.filter((row) => row.eventCount > 0 || row.totalTokens > 0)
  )
}

/** Drop another shard's event contributions from a retained file projection. */
export function subtractFileProjections(
  base: { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] },
  toRemove: { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] }
): { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] } {
  const sessionsById = new Map(base.sessions.map((session) => [session.sessionId, { ...session }]))
  for (const session of toRemove.sessions) {
    const existing = sessionsById.get(session.sessionId)
    if (!existing) {
      continue
    }
    existing.eventCount -= session.eventCount
    existing.totalInputTokens -= session.totalInputTokens
    existing.totalCachedInputTokens -= session.totalCachedInputTokens
    existing.totalOutputTokens -= session.totalOutputTokens
    existing.totalReasoningOutputTokens -= session.totalReasoningOutputTokens
    existing.totalTokens -= session.totalTokens
    subtractBreakdown(
      existing.locationBreakdown,
      session.locationBreakdown,
      (entry) => entry.locationKey
    )
    subtractBreakdown(existing.modelBreakdown, session.modelBreakdown, (entry) => entry.modelKey)
    subtractBreakdown(
      existing.locationModelBreakdown,
      session.locationModelBreakdown,
      (entry) => `${entry.locationKey}\0${entry.modelKey}`
    )
    if (existing.eventCount <= 0 && existing.totalTokens <= 0) {
      sessionsById.delete(session.sessionId)
    }
  }

  const dailyByKey = new Map(
    base.dailyAggregates.map((aggregate) => [usageDailyAggregateKey(aggregate), { ...aggregate }])
  )
  for (const aggregate of toRemove.dailyAggregates) {
    const existing = dailyByKey.get(usageDailyAggregateKey(aggregate))
    if (!existing) {
      continue
    }
    subtractTokenTotals(existing, aggregate)
    if (existing.eventCount <= 0 && existing.totalTokens <= 0) {
      dailyByKey.delete(usageDailyAggregateKey(aggregate))
    }
  }
  return {
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}

function partitionRetainedOwnedKeys(
  filePath: string,
  previous: QwenUsagePersistedFile,
  eventOwnerByKey: Map<string, string>
): { reclaimable: string[]; conflicting: string[] } {
  const reclaimable: string[] = []
  const conflicting: string[] = []
  for (const eventKey of previous.ownedEventKeys) {
    const owner = eventOwnerByKey.get(eventKey)
    if (owner !== undefined && owner !== filePath) {
      conflicting.push(eventKey)
    } else {
      reclaimable.push(eventKey)
    }
  }
  return { reclaimable, conflicting }
}

async function projectConflictingOwnedKeys(
  conflictingKeys: string[],
  eventOwnerByKey: Map<string, string>,
  cwdBySession: ReadonlyMap<string, string | null>,
  resolveWorktree: UsageWorktreeResolver
): Promise<{
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
} | null> {
  const keysByOwnerPath = new Map<string, string[]>()
  for (const eventKey of conflictingKeys) {
    const ownerPath = eventOwnerByKey.get(eventKey)
    if (!ownerPath) {
      continue
    }
    const ownerKeys = keysByOwnerPath.get(ownerPath) ?? []
    ownerKeys.push(eventKey)
    keysByOwnerPath.set(ownerPath, ownerKeys)
  }
  const sessionsById = new Map<string, QwenUsageSession>()
  const dailyByKey = new Map<string, QwenUsageDailyAggregate>()
  for (const [ownerPath, ownedKeys] of keysByOwnerPath) {
    const projected = await projectQwenUsageOwnedKeysFromFile(
      ownerPath,
      new Set(ownedKeys),
      cwdBySession,
      resolveWorktree
    )
    if (!projected) {
      return null
    }
    mergeSessions(sessionsById, projected.sessions)
    mergeDailyAggregates(dailyByKey, projected.dailyAggregates)
  }
  return {
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}

/** Keep the last good projection and restore its claims after a failed reparse. */
export async function retainPreviousProjection(
  filePath: string,
  previous: QwenUsagePersistedFile,
  cwdIndexFingerprint: string,
  processedByPath: Map<string, QwenUsagePersistedFile>,
  eventOwnerByKey: Map<string, string>,
  context: {
    cwdBySession: ReadonlyMap<string, string | null>
    resolveWorktree: UsageWorktreeResolver
  }
): Promise<void> {
  const { reclaimable, conflicting } = partitionRetainedOwnedKeys(
    filePath,
    previous,
    eventOwnerByKey
  )
  if (reclaimable.length === 0) {
    console.warn(
      '[qwen-usage] Skipping previous projection restore; all owned keys moved to other shards:',
      filePath
    )
    return
  }

  let sessions = previous.sessions
  let dailyAggregates = previous.dailyAggregates
  if (conflicting.length > 0) {
    console.warn(
      '[qwen-usage] Restoring previous projection without keys owned by other shards:',
      filePath
    )
    const reclaimableSet = new Set(reclaimable)
    const rebuilt = await projectQwenUsageOwnedKeysFromFile(
      filePath,
      reclaimableSet,
      context.cwdBySession,
      context.resolveWorktree
    )
    if (rebuilt) {
      sessions = rebuilt.sessions
      dailyAggregates = rebuilt.dailyAggregates
    } else {
      const conflictingProjection = await projectConflictingOwnedKeys(
        conflicting,
        eventOwnerByKey,
        context.cwdBySession,
        context.resolveWorktree
      )
      if (!conflictingProjection) {
        console.warn(
          '[qwen-usage] Skipping previous projection restore; could not trim conflicting keys:',
          filePath
        )
        return
      }
      const trimmed = subtractFileProjections(
        { sessions: previous.sessions, dailyAggregates: previous.dailyAggregates },
        conflictingProjection
      )
      sessions = trimmed.sessions
      dailyAggregates = trimmed.dailyAggregates
    }
  }

  processedByPath.set(filePath, {
    ...previous,
    sessions,
    dailyAggregates,
    ownedEventKeys: reclaimable,
    cwdIndexFingerprint: previous.cwdIndexFingerprint ?? cwdIndexFingerprint,
    parseCheckpoint: conflicting.length > 0 ? null : previous.parseCheckpoint
  })
  for (const eventKey of reclaimable) {
    if (!eventOwnerByKey.has(eventKey)) {
      eventOwnerByKey.set(eventKey, filePath)
    }
  }
}

/** Deduplicate event keys; unstable ids get an occurrence suffix. */
export function eventKeyWithOccurrence(
  contentKey: string,
  occurrence: number,
  hasStableEventId: boolean
): string {
  return hasStableEventId ? contentKey : `${contentKey}#${occurrence}`
}
