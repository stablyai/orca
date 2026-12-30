import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsageParseResumeState,
  ClaudeUsagePersistedFile,
  ClaudeUsageSession
} from './types'
import { SessionDailyBuilder } from '../usage/reporting/session-daily-builder'
import type { SessionDailyProjection } from '../usage/reporting/session-daily-projection'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import {
  getClaudeUsageProcessedFileStat,
  readClaudeUsageScanFile,
  type ClaudeUsageScanFile
} from './transcript-record-parser'
import { buildWorktreeLookup, type ClaudeUsageWorktreeRef } from './worktree-attribution'
import {
  finalizeClaudeSessions,
  mergeClaudeDailyAggregates,
  mergeClaudeSessions
} from './usage-aggregation'
import {
  CLAUDE_USAGE_PROJECTION_VERSION,
  projectClaudeUsageScanFile
} from './transcript-usage-projection'
import { reconcileDeferredClaudeTokenMaxima } from './deferred-token-maxima'
import {
  normalizeClaudeUsageSourceFiles,
  type ClaudeUsageVerifiedSources
} from './persisted-projection-validation'

import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getUsageTimeZoneKey } from '../usage/reporting/range-query/usage-calendar-range'
import {
  createUsageScanCheckpointClock,
  UsageScanReadBudget,
  type UsageScanCheckpoint
} from '../usage/source-input/usage-scan-pacing'

const FILE_SCAN_BATCH_SIZE = 4

type ClaudeUsageFilePlan = {
  previous: ClaudeUsagePersistedFile | undefined
  reusable: boolean
  resume: ClaudeUsageParseResumeState | null
  /** Bytes a changed file's read covers: its unread suffix when resumed. */
  readBytes: number
}

async function planClaudeUsageFile(
  filePath: string,
  previous: ClaudeUsagePersistedFile | undefined,
  resumable: ReadonlySet<ClaudeUsagePersistedFile>,
  timeZone: string
): Promise<ClaudeUsageFilePlan> {
  const fileInfo = await getClaudeUsageProcessedFileStat(filePath)
  const validProjection =
    previous &&
    Array.isArray(previous.sessions) &&
    Array.isArray(previous.dailyAggregates) &&
    Array.isArray(previous.ownedDedupeKeys) &&
    typeof previous.hasDeferredClaims === 'boolean' &&
    previous.projectionVersion === CLAUDE_USAGE_PROJECTION_VERSION &&
    previous.projectionTimeZone === timeZone
  const previousId = previous?.physicalFileId ?? previous?.parseResumeState?.physicalFileId
  const reusable = Boolean(
    validProjection &&
    previous.physicalFileId !== undefined &&
    typeof previous.ctimeMs === 'number' &&
    previous.mtimeMs === fileInfo.mtimeMs &&
    previous.size === fileInfo.size &&
    (previous.ctimeMs === undefined || previous.ctimeMs === fileInfo.ctimeMs) &&
    (!previousId || !fileInfo.physicalFileId || previousId === fileInfo.physicalFileId)
  )
  const resume =
    !reusable && validProjection && fileInfo.size > previous.size && resumable.has(previous)
      ? (previous.parseResumeState ?? null)
      : null
  return {
    previous,
    reusable,
    resume,
    readBytes: reusable ? 0 : fileInfo.size - (resume?.parsedBytes ?? 0)
  }
}

/** Claude or the user can delete a transcript between its listing and its read. */
async function nullIfDeleted<T>(pending: Promise<T>): Promise<T | null> {
  try {
    return await pending
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

export async function scanClaudeUsageFiles(
  worktrees: ClaudeUsageWorktreeRef[],
  previousProcessedFiles: ClaudeUsagePersistedFile[] = [],
  onFilesScanned?: (count: number) => void,
  profileDirs?: string[],
  verifiedSources?: ClaudeUsageVerifiedSources,
  onCheckpoint?: UsageScanCheckpoint<ClaudeUsagePersistedFile>
): Promise<{
  processedFiles: ClaudeUsagePersistedFile[]
  sessionDaily: SessionDailyProjection
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
}> {
  const listedFiles = await listClaudeTranscriptFiles(profileDirs)
  const timeZone = getUsageTimeZoneKey()
  const normalized = normalizeClaudeUsageSourceFiles(previousProcessedFiles, verifiedSources)
  previousProcessedFiles = normalized.processedFiles
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const worktreeLookup = await buildWorktreeLookup(worktrees)
  const plans = new Map<string, ClaudeUsageFilePlan>()
  for (let index = 0; index < listedFiles.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = listedFiles.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const batchPlans = await Promise.all(
      batch.map((path) =>
        nullIfDeleted(
          planClaudeUsageFile(path, previousByPath.get(path), normalized.resumable, timeZone)
        )
      )
    )
    for (const [offset, plan] of batchPlans.entries()) {
      if (plan) {
        plans.set(batch[offset], plan)
      }
    }
    onFilesScanned?.(batch.length)
    if (index + batch.length < listedFiles.length) {
      await yieldToEventLoop()
    }
  }
  const files = listedFiles.filter((path) => plans.has(path))
  const lostOwner = previousProcessedFiles.some(
    (previous) => previous.ownedDedupeKeys?.length > 0 && !plans.has(previous.path)
  )
  const ownerByKey = new Map<string, string>()
  const projections = new Map<string, ClaudeUsagePersistedFile>()
  const dirtyPaths = new Set<string>()
  const dirtyFullReadOwners = new Set<string>()
  for (const path of files) {
    const plan = plans.get(path)!
    if (plan.reusable && plan.previous) {
      projections.set(path, plan.previous)
      if (plan.previous.deferredReconcilePending) {
        dirtyPaths.add(path)
        if (plan.previous.ownedDedupeKeys.length > 0) {
          dirtyFullReadOwners.add(path)
        }
      }
    }
  }
  const changed = files.filter((path) => !plans.get(path)?.reusable)
  // Only reads, owner loss or pending reconciliation can consult the ownership index.
  if (changed.length > 0 || lostOwner || dirtyPaths.size > 0) {
    for (const path of files) {
      const previousKeys = plans.get(path)?.previous?.ownedDedupeKeys
      for (const key of Array.isArray(previousKeys) ? previousKeys : []) {
        if (!ownerByKey.has(key)) {
          ownerByKey.set(key, path)
        }
      }
    }
  }
  let lateOwnerLoss = lostOwner
  const publishRead = async (
    path: string,
    read: ClaudeUsageScanFile | null,
    previous?: ClaudeUsagePersistedFile
  ): Promise<void> => {
    const releasedKeys: string[] = []
    if (!read?.resumed) {
      const previousKeys = previous?.ownedDedupeKeys
      for (const key of Array.isArray(previousKeys) ? previousKeys : []) {
        if (ownerByKey.get(key) === path) {
          ownerByKey.delete(key)
          releasedKeys.push(key)
        }
      }
    }
    if (!read) {
      plans.delete(path)
      projections.delete(path)
      // Forks that deferred to a deleted file must reclaim the turns they share with it.
      lateOwnerLoss ||= releasedKeys.length > 0
      return
    }
    const projected = await projectClaudeUsageScanFile(
      read,
      worktreeLookup,
      timeZone,
      (key) => {
        const owner = ownerByKey.get(key)
        if (owner !== undefined && owner !== path) {
          return false
        }
        ownerByKey.set(key, path)
        return true
      },
      previous
    )
    const retainedKeys = new Set(projected.ownedDedupeKeys)
    lateOwnerLoss ||= releasedKeys.some((key) => !retainedKeys.has(key))
    projections.set(path, projected)
    dirtyPaths.add(path)
    if (
      (!read.resumed || previous?.deferredReconcilePending) &&
      projected.ownedDedupeKeys.length > 0
    ) {
      dirtyFullReadOwners.add(path)
    }
  }
  const readBudget = new UsageScanReadBudget()
  const checkpointDue = createUsageScanCheckpointClock()
  for (let index = 0; index < changed.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = changed.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const reads = await Promise.all(
      batch.map((path) => nullIfDeleted(readClaudeUsageScanFile(path, plans.get(path)?.resume)))
    )
    for (const [offset, path] of batch.entries()) {
      await publishRead(path, reads[offset], plans.get(path)?.previous)
    }
    onFilesScanned?.(batch.length)
    await readBudget.consume(
      batch.reduce((sum, path) => sum + (plans.get(path)?.readBytes ?? 0), 0)
    )
    // A pending reclaim must finish first: a checkpoint would erase the lost owner that triggers it.
    if (onCheckpoint && !lateOwnerLoss && checkpointDue()) {
      // Unread files keep their previous record, so ownership matches a scan that stopped here.
      await onCheckpoint(
        files.flatMap((path) => {
          const entry = projections.get(path) ?? plans.get(path)?.previous
          if (!entry) {
            return []
          }
          return dirtyPaths.has(path) &&
            (entry.ownedDedupeKeys.length > 0 || (entry.deferredTokenMaxima?.length ?? 0) > 0)
            ? [{ ...entry, deferredReconcilePending: true }]
            : [entry]
        })
      )
    }
    if (index + batch.length < changed.length) {
      await yieldToEventLoop()
    }
  }
  // A planned owner can rotate during its read; previously deferred files must then reclaim.
  while (lateOwnerLoss) {
    lateOwnerLoss = false
    for (const path of files) {
      const previous = projections.get(path)
      if (!previous?.hasDeferredClaims) {
        continue
      }
      await publishRead(path, await nullIfDeleted(readClaudeUsageScanFile(path)), previous)
      onFilesScanned?.(1)
      await readBudget.consume(previous.size)
    }
  }
  // Coalesce deferred maxima only for changed or checkpoint-interrupted files, then update each affected owner once.
  await reconcileDeferredClaudeTokenMaxima({
    projections,
    ownerByKey,
    dirtyPaths,
    dirtyFullReadOwners,
    reprojectSmallOwner: async (ownerPath, ownerProjection, updates) => {
      let ownerRead: ClaudeUsageScanFile
      try {
        ownerRead = await readClaudeUsageScanFile(ownerPath)
      } catch {
        return 'failed'
      }
      const rereadKeys = new Set<string>()
      for (const turn of ownerRead.turns) {
        if (turn.dedupeKey) {
          rereadKeys.add(turn.dedupeKey)
        }
      }
      // If the owner dropped a key before this re-read, keep the prior stat so the next scan reclaims it.
      if (ownerProjection.ownedDedupeKeys.some((key) => !rereadKeys.has(key))) {
        return 'failed'
      }
      const reprojected = await projectClaudeUsageScanFile(
        ownerRead,
        worktreeLookup,
        timeZone,
        (key) => {
          const owner = ownerByKey.get(key)
          if (owner !== undefined && owner !== ownerPath) {
            return false
          }
          ownerByKey.set(key, ownerPath)
          return true
        },
        undefined,
        updates
      )
      // If the owner grew with new deferred rows before this re-read, reconcile them on the next scan.
      const hasNewDeferred = Boolean(
        reprojected.deferredTokenMaxima?.length &&
        (reprojected.size !== ownerProjection.size ||
          reprojected.mtimeMs !== ownerProjection.mtimeMs)
      )
      projections.set(
        ownerPath,
        hasNewDeferred ? { ...reprojected, deferredReconcilePending: true } : reprojected
      )
      onFilesScanned?.(1)
      await readBudget.consume(ownerProjection.size)
      return hasNewDeferred ? 'pending' : 'ok'
    }
  })
  const processedFiles: ClaudeUsagePersistedFile[] = []
  const sessionsById = new Map<string, ClaudeUsageSession>()
  const dailyByKey = new Map<string, ClaudeUsageDailyAggregate>()
  const details = new SessionDailyBuilder('claude')
  for (const path of files) {
    const processed = projections.get(path)
    if (processed) {
      processedFiles.push(processed)
      mergeClaudeSessions(sessionsById, processed.sessions)
      mergeClaudeDailyAggregates(dailyByKey, processed.dailyAggregates, false)
      for (const row of processed.dailyAggregates) {
        details.add(row)
      }
    }
  }
  const sessions = finalizeClaudeSessions(sessionsById)
  const dailyAggregates = [...dailyByKey.values()].sort((a, b) =>
    a.day === b.day ? a.projectLabel.localeCompare(b.projectLabel) : a.day.localeCompare(b.day)
  )
  return {
    processedFiles,
    sessions,
    dailyAggregates,
    sessionDaily: details.finish(sessions, dailyAggregates)
  }
}
