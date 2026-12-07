import { stat } from 'node:fs/promises'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { buildQwenSessionCwdIndex } from './qwen-session-cwd-index'
import { resolveQwenScanRoots } from '../../shared/agent-usage/analytics/qwen-usage-path'
import { listQwenTokenUsageFiles, type QwenTokenUsageFileRef } from './qwen-token-usage-discovery'
import { parseQwenUsageFile } from './qwen-usage-file-parse'
import { qwenUsageAggregation, retainPreviousProjection } from './scanner-reuse'
import type {
  QwenUsageDailyAggregate,
  QwenUsagePersistedFile,
  QwenUsageProcessedFile,
  QwenUsageSession
} from './types'

// Re-export aggregation so existing importers keep a stable path.
export { qwenUsageAggregation } from './scanner-reuse'
export { parseQwenUsageFile } from './qwen-usage-file-parse'

const YIELD_EVERY_FILES = 10

type QwenTokenUsageFileInfo = QwenTokenUsageFileRef & QwenUsageProcessedFile

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function statTokenUsageFile(
  ref: QwenTokenUsageFileRef
): Promise<QwenTokenUsageFileInfo | null> {
  try {
    const fileStat = await stat(ref.path)
    return fileStat.isFile() ? { ...ref, mtimeMs: fileStat.mtimeMs, size: fileStat.size } : null
  } catch {
    return null
  }
}

function indexNowResolvesSessions(
  previous: QwenUsagePersistedFile,
  cwdBySession: ReadonlyMap<string, string | null>
): boolean {
  return (previous.unresolvedSessionIds ?? []).some((sessionId) => {
    const cwd = cwdBySession.get(sessionId)
    return cwd !== undefined && cwd !== null
  })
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

  const files: QwenTokenUsageFileInfo[] = []
  for (const [index, ref] of refs.entries()) {
    const info = await statTokenUsageFile(ref)
    if (info) {
      files.push(info)
    }
    if ((index + 1) % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const currentPaths = new Set(files.map((file) => file.path))
  const lostOwnerPath = previousProcessedFiles.some(
    (file) => !currentPaths.has(file.path) && file.ownedEventKeys.length > 0
  )
  const anyShardContentChanged = files.some((file) => {
    const previous = previousByPath.get(file.path)
    return (
      previous !== undefined && (previous.mtimeMs !== file.mtimeMs || previous.size !== file.size)
    )
  })
  const eventOwnerByKey = new Map<string, string>()
  const claimFor =
    (path: string) =>
    (eventKey: string): boolean => {
      const owner = eventOwnerByKey.get(eventKey)
      // Same-path duplicates must not recount; other owners stay deferred.
      if (owner !== undefined) {
        return false
      }
      eventOwnerByKey.set(eventKey, path)
      return true
    }
  const releaseClaimsFor = (path: string): void => {
    for (const [eventKey, owner] of eventOwnerByKey) {
      if (owner === path) {
        eventOwnerByKey.delete(eventKey)
      }
    }
  }

  const needsParsing = (file: QwenTokenUsageFileInfo): boolean => {
    const previous = previousByPath.get(file.path)
    if (!previous) {
      return true
    }
    const mustReclaimDeferred =
      previous.hasDeferredClaims !== false && (lostOwnerPath || anyShardContentChanged)
    if (mustReclaimDeferred) {
      return true
    }
    if (previous.mtimeMs !== file.mtimeMs || previous.size !== file.size) {
      return true
    }
    return false
  }

  const mayNeedAttributionRefresh = previousProcessedFiles.some(
    (file) => (file.unresolvedSessionIds?.length ?? 0) > 0
  )
  const anyNeedsParsing = files.some(needsParsing) || mayNeedAttributionRefresh
  const cwdIndex = anyNeedsParsing ? await buildQwenSessionCwdIndex(roots) : null
  const cwdBySession = cwdIndex?.cwdBySession ?? new Map<string, string | null>()
  const cwdIndexFingerprint = cwdIndex?.fingerprint ?? ''

  const isStatUnchanged = (file: QwenTokenUsageFileInfo): boolean => {
    const previous = previousByPath.get(file.path)
    if (!previous || needsParsing(file)) {
      return false
    }
    if (indexNowResolvesSessions(previous, cwdBySession)) {
      return false
    }
    if (
      (previous.unresolvedSessionIds?.length ?? 0) > 0 &&
      previous.cwdIndexFingerprint !== cwdIndexFingerprint
    ) {
      return false
    }
    return true
  }

  // Cross-shard reclaim needs parsed owners first; do not pin claims from stat-unchanged copies.
  if (!anyShardContentChanged) {
    for (const file of files) {
      const previous = previousByPath.get(file.path)
      if (!previous || needsParsing(file)) {
        continue
      }
      for (const eventKey of previous.ownedEventKeys) {
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, file.path)
        }
      }
    }
  }

  const needsOwnershipRefresh = (file: QwenTokenUsageFileInfo): boolean => {
    const previous = previousByPath.get(file.path)
    if (!previous || !anyShardContentChanged || !isStatUnchanged(file)) {
      return false
    }
    return previous.ownedEventKeys.length > 0
  }

  const processedByPath = new Map<string, QwenUsagePersistedFile>()
  let parsedCount = 0

  const parseFile = async (file: QwenTokenUsageFileInfo): Promise<void> => {
    const previous = processedByPath.get(file.path) ?? previousByPath.get(file.path)
    try {
      const attributionRefresh = previous ? indexNowResolvesSessions(previous, cwdBySession) : false
      // Worktree reread markers and deferred reclaim need a full parse, not append-only resume.
      const mustFullReparse =
        attributionRefresh ||
        (previous !== undefined &&
          (previous.mtimeMs < 0 ||
            previous.size < 0 ||
            (previous.hasDeferredClaims !== false && (lostOwnerPath || anyShardContentChanged))))
      const previousForParse =
        attributionRefresh || !previous
          ? undefined
          : mustFullReparse
            ? { ...previous, parseCheckpoint: null }
            : previous
      // Full reread replaces reserved keys; release first so this pass can reclaim cleanly.
      if (mustFullReparse || attributionRefresh || !previous?.parseCheckpoint) {
        releaseClaimsFor(file.path)
      }
      const processed = await parseQwenUsageFile({
        info: file,
        cwdBySession,
        resolveWorktree,
        claimEventKey: claimFor(file.path),
        releaseClaimedEventKeys: () => releaseClaimsFor(file.path),
        retainPriorPrefixKey: (eventKey) => {
          const owner = eventOwnerByKey.get(eventKey)
          return owner === undefined || owner === file.path
        },
        previous: previousForParse
      })
      // Drop stale reserved keys that this successful parse no longer owns.
      releaseClaimsFor(file.path)
      for (const eventKey of processed.ownedEventKeys) {
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, file.path)
        }
      }
      processedByPath.set(file.path, {
        ...processed,
        cwdIndexFingerprint
      })
    } catch (error) {
      // Drop claims from the failed attempt so another shard can still own those events.
      releaseClaimsFor(file.path)
      if (previous) {
        console.warn(
          '[qwen-usage] Keeping previous projection for unreadable shard:',
          file.path,
          error
        )
        await retainPreviousProjection(
          file.path,
          previous,
          cwdIndexFingerprint,
          processedByPath,
          eventOwnerByKey,
          { cwdBySession, resolveWorktree }
        )
      } else {
        console.warn(
          '[qwen-usage] Skipping unreadable shard with no prior projection:',
          file.path,
          error
        )
      }
    }
    onFilesScanned?.(1)
    parsedCount++
    if (parsedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  let lostOwnerKeys = false
  const recordLostOwnerKeys = (
    filePath: string,
    previous: QwenUsagePersistedFile | undefined,
    processed: QwenUsagePersistedFile
  ): void => {
    if (!previous) {
      return
    }
    const currentKeys = new Set(processed.ownedEventKeys)
    for (const eventKey of previous.ownedEventKeys) {
      if (!currentKeys.has(eventKey) && eventOwnerByKey.get(eventKey) === filePath) {
        eventOwnerByKey.delete(eventKey)
        lostOwnerKeys = true
      }
    }
  }

  const parseAndRecord = async (file: QwenTokenUsageFileInfo): Promise<void> => {
    const before = processedByPath.get(file.path) ?? previousByPath.get(file.path)
    await parseFile(file)
    const processed = processedByPath.get(file.path)
    if (processed) {
      recordLostOwnerKeys(file.path, before, processed)
    }
  }

  for (const file of files) {
    if (isStatUnchanged(file)) {
      continue
    }
    await parseAndRecord(file)
  }

  for (const file of files) {
    if (!needsOwnershipRefresh(file)) {
      continue
    }
    await parseAndRecord(file)
  }

  while (lostOwnerKeys) {
    lostOwnerKeys = false
    for (const file of files) {
      const previous = processedByPath.get(file.path) ?? previousByPath.get(file.path)
      if (!previous?.hasDeferredClaims) {
        continue
      }
      await parseAndRecord(file)
    }
  }

  for (const file of files) {
    const previous = previousByPath.get(file.path)
    if (!previous || !isStatUnchanged(file) || needsOwnershipRefresh(file)) {
      continue
    }
    processedByPath.set(file.path, {
      ...previous,
      cwdIndexFingerprint: previous.cwdIndexFingerprint ?? cwdIndexFingerprint
    })
  }

  const processedFiles: QwenUsagePersistedFile[] = []
  const sessionsById = new Map<string, QwenUsageSession>()
  const dailyByKey = new Map<string, QwenUsageDailyAggregate>()
  for (const file of files) {
    const processed = processedByPath.get(file.path)
    if (!processed) {
      continue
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
