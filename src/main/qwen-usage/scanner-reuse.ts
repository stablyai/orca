import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { projectQwenUsageOwnedKeysFromFile } from './qwen-usage-file-parse'
import {
  qwenUsageAggregation,
  subtractFileProjections,
  type QwenUsageFileProjection
} from './qwen-usage-projection'
import type { QwenUsageDailyAggregate, QwenUsagePersistedFile, QwenUsageSession } from './types'

export { qwenUsageAggregation } from './qwen-usage-projection'

const { finalizeSessions, mergeSessions, mergeDailyAggregates, sortDailyAggregates } =
  qwenUsageAggregation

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
): Promise<QwenUsageFileProjection | null> {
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

export function indexNowResolvesSessions(
  previous: QwenUsagePersistedFile,
  cwdBySession: ReadonlyMap<string, string | null>
): boolean {
  return (previous.unresolvedSessionIds ?? []).some((sessionId) => {
    const cwd = cwdBySession.get(sessionId)
    return cwd !== undefined && cwd !== null
  })
}

/**
 * Peer rereads use today's attribution; only subtract them when the saved rows were built the same way.
 * Reread markers mean the worktree set changed; newly resolved sessions moved off the unscoped row.
 */
function savedAttributionIsCurrent(
  previous: QwenUsagePersistedFile,
  cwdBySession: ReadonlyMap<string, string | null>
): boolean {
  return (
    previous.mtimeMs >= 0 && previous.size >= 0 && !indexNowResolvesSessions(previous, cwdBySession)
  )
}

async function trimConflictingKeys(
  filePath: string,
  previous: QwenUsagePersistedFile,
  reclaimable: string[],
  conflicting: string[],
  eventOwnerByKey: Map<string, string>,
  context: {
    cwdBySession: ReadonlyMap<string, string | null>
    resolveWorktree: UsageWorktreeResolver
  }
): Promise<QwenUsageFileProjection | null> {
  const rebuilt = await projectQwenUsageOwnedKeysFromFile(
    filePath,
    new Set(reclaimable),
    context.cwdBySession,
    context.resolveWorktree
  )
  if (rebuilt) {
    return rebuilt
  }
  if (!savedAttributionIsCurrent(previous, context.cwdBySession)) {
    return null
  }
  const conflictingProjection = await projectConflictingOwnedKeys(
    conflicting,
    eventOwnerByKey,
    context.cwdBySession,
    context.resolveWorktree
  )
  return conflictingProjection
    ? subtractFileProjections(
        { sessions: previous.sessions, dailyAggregates: previous.dailyAggregates },
        conflictingProjection
      )
    : null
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

  let projection: QwenUsageFileProjection = {
    sessions: previous.sessions,
    dailyAggregates: previous.dailyAggregates
  }
  if (conflicting.length > 0) {
    console.warn(
      '[qwen-usage] Restoring previous projection without keys owned by other shards:',
      filePath
    )
    const trimmed = await trimConflictingKeys(
      filePath,
      previous,
      reclaimable,
      conflicting,
      eventOwnerByKey,
      context
    )
    if (!trimmed) {
      console.warn(
        '[qwen-usage] Skipping previous projection restore; could not trim conflicting keys exactly:',
        filePath
      )
      return
    }
    projection = trimmed
  }

  processedByPath.set(filePath, {
    ...previous,
    ...projection,
    ownedEventKeys: reclaimable,
    // Dropped keys are now deferred: a later reclaim must full-reread this shard from offset 0.
    hasDeferredClaims: previous.hasDeferredClaims || conflicting.length > 0,
    cwdIndexFingerprint: previous.cwdIndexFingerprint ?? cwdIndexFingerprint,
    parseCheckpoint: conflicting.length > 0 ? null : previous.parseCheckpoint
  })
  for (const eventKey of reclaimable) {
    if (!eventOwnerByKey.has(eventKey)) {
      eventOwnerByKey.set(eventKey, filePath)
    }
  }
}
