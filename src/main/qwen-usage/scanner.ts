import { stat } from 'node:fs/promises'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { buildQwenSessionCwdIndex } from './qwen-session-cwd-index'
import { resolveQwenScanRoots } from '../../shared/agent-usage/analytics/qwen-usage-path'
import { listQwenTokenUsageFiles } from './qwen-token-usage-discovery'
import {
  parseQwenUsageFile,
  QwenShardUnstableError,
  qwenShardStat,
  type QwenUsageFileParseInput
} from './qwen-usage-file-parse'
import { qwenUsageAggregation } from './qwen-usage-projection'
import type { QwenUsageDailyAggregate, QwenUsagePersistedFile, QwenUsageSession } from './types'

const YIELD_EVERY_FILES = 10

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function attributionUnchanged(
  previous: QwenUsagePersistedFile,
  cwdBySession: ReadonlyMap<string, string | null>
): boolean {
  return previous.sessionCwds.every(
    ([sessionId, cwd]) => (cwdBySession.get(sessionId) ?? null) === cwd
  )
}

/** Owner of a key is the first shard in path order that contains it. */
function ownershipUnchanged(
  previous: QwenUsagePersistedFile,
  earlierKeys: ReadonlySet<string>
): boolean {
  const deferred = new Set(previous.deferredEventKeys)
  return previous.eventKeys.every(
    (eventKey) => earlierKeys.has(eventKey) === deferred.has(eventKey)
  )
}

type ShardScanContext = Omit<QwenUsageFileParseInput, 'path'> & {
  onParsed: () => Promise<void>
}

async function scanShard(
  path: string,
  previous: QwenUsagePersistedFile | undefined,
  context: ShardScanContext
): Promise<QwenUsagePersistedFile | null> {
  try {
    const stats = await stat(path, { bigint: true })
    if (!stats.isFile()) {
      return null
    }
    const current = qwenShardStat(stats)
    if (
      previous !== undefined &&
      current.fileId !== null &&
      current.fileId === previous.fileId &&
      current.size === previous.size &&
      current.mtimeMs === previous.mtimeMs &&
      current.ctimeNs === previous.ctimeNs &&
      attributionUnchanged(previous, context.cwdBySession) &&
      ownershipUnchanged(previous, context.earlierKeys)
    ) {
      return previous
    }
    const parsed = await parseQwenUsageFile({ ...context, path })
    await context.onParsed()
    return parsed
  } catch (error) {
    if (isMissingPathError(error)) {
      return null
    }
    // Only a projection that is still exact may stand in for an unreadable shard; otherwise fail the
    // scan so the store keeps the last good report and surfaces the error.
    const previousStillExact =
      previous !== undefined &&
      previous.mtimeMs >= 0 &&
      attributionUnchanged(previous, context.cwdBySession) &&
      ownershipUnchanged(previous, context.earlierKeys)
    if (error instanceof QwenShardUnstableError) {
      throw error
    }
    if (!previousStillExact) {
      throw new Error(`Qwen usage shard could not be read: ${path}`, { cause: error })
    }
    console.warn('[qwen-usage] Keeping previous projection for unreadable shard:', path, error)
    return previous
  }
}

export async function scanQwenUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: QwenUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  qwenHomes?: readonly string[]
): Promise<{
  processedFiles: QwenUsagePersistedFile[]
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
}> {
  const roots = qwenHomes && qwenHomes.length > 0 ? qwenHomes : resolveQwenScanRoots()
  const refs = await listQwenTokenUsageFiles(roots)
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  // Memoized by a stat fingerprint, so unchanged attribution sources are not reread.
  const { cwdBySession } = await buildQwenSessionCwdIndex(roots)
  const earlierKeys = new Set<string>()
  let parsedCount = 0
  const context: ShardScanContext = {
    cwdBySession,
    resolveWorktree,
    earlierKeys,
    onParsed: async () => {
      onFilesScanned?.(1)
      parsedCount++
      if (parsedCount % YIELD_EVERY_FILES === 0) {
        await yieldToEventLoop()
      }
    }
  }

  const processedFiles: QwenUsagePersistedFile[] = []
  const sessionsById = new Map<string, QwenUsageSession>()
  const dailyByKey = new Map<string, QwenUsageDailyAggregate>()
  // Path order is the ownership order; each shard only depends on the shards before it.
  for (const { path } of refs) {
    const processed = await scanShard(path, previousByPath.get(path), context)
    if (!processed) {
      continue
    }
    for (const eventKey of processed.eventKeys) {
      earlierKeys.add(eventKey)
    }
    processedFiles.push(processed)
    qwenUsageAggregation.mergeSessions(sessionsById, processed.sessions)
    qwenUsageAggregation.mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedFiles,
    sessions: qwenUsageAggregation.finalizeSessions(sessionsById),
    dailyAggregates: qwenUsageAggregation.sortDailyAggregates(dailyByKey)
  }
}
