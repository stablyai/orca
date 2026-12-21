import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsageParseResumeState,
  ClaudeUsagePersistedFile,
  ClaudeUsageSession
} from './types'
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
  claudeUsageProjectionMode,
  sameClaudeSource,
  projectedClaudeSessions,
  projectClaudeUsageScanFile
} from './transcript-usage-projection'
import { reconcileDeferredClaudeTokenMaxima } from './deferred-token-maxima'
import {
  normalizeClaudeUsageSourceFiles,
  type ClaudeUsageVerifiedSources
} from './persisted-projection-validation'

import {
  createUsageScanCheckpointClock,
  UsageScanReadBudget,
  type UsageScanCheckpoint
} from '../usage/source-input/usage-scan-pacing'

const FILE_SCAN_BATCH_SIZE = 4

type ClaudeUsageFilePlan = {
  previous: ClaudeUsagePersistedFile | undefined
  mode: ReturnType<typeof claudeUsageProjectionMode>
  resume: ClaudeUsageParseResumeState | null
  reproject: boolean
  /** Bytes a changed file's read covers: its unread suffix when resumed. */
  readBytes: number
}

async function planClaudeUsageFile(
  filePath: string,
  previous: ClaudeUsagePersistedFile | undefined,
  resumable: ReadonlySet<ClaudeUsagePersistedFile>
): Promise<ClaudeUsageFilePlan> {
  const fileInfo = await getClaudeUsageProcessedFileStat(filePath)
  const projection = previous ? claudeUsageProjectionMode(previous) : 'rebuild'
  const reusable = previous && projection !== 'rebuild' && sameClaudeSource(previous, fileInfo)
  const mode = reusable ? projection : 'rebuild'
  const canResume = previous && projection !== 'rebuild' && resumable.has(previous)
  const resumeState =
    canResume && (mode === 'upgrade' || fileInfo.size > previous.size)
      ? (previous.parseResumeState ?? null)
      : null
  const skipped = projection === 'reuse' ? (resumeState?.parsedBytes ?? 0) : 0
  return {
    previous,
    mode,
    resume: resumeState,
    reproject: projection === 'upgrade',
    readBytes: mode === 'reuse' ? 0 : fileInfo.size - skipped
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
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
}> {
  const files = await listClaudeTranscriptFiles(profileDirs)
  const normalized = normalizeClaudeUsageSourceFiles(previousProcessedFiles, verifiedSources)
  previousProcessedFiles = normalized.processedFiles
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const worktreeLookup = await buildWorktreeLookup(worktrees)
  const plans = new Map<string, ClaudeUsageFilePlan>()
  for (let index = 0; index < files.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = files.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const batchPlans = await Promise.all(
      batch.map((path) => planClaudeUsageFile(path, previousByPath.get(path), normalized.resumable))
    )
    for (const [offset, plan] of batchPlans.entries()) {
      plans.set(batch[offset], plan)
    }
    onFilesScanned?.(batch.length)
    if (index + batch.length < files.length) {
      await yieldToEventLoop()
    }
  }
  const lostOwner = previousProcessedFiles.some(
    (previous) => previous.ownedDedupeKeys?.length > 0 && !plans.has(previous.path)
  )
  const ownerByKey = new Map<string, string>()
  const claimFor =
    (path: string) =>
    (key: string): boolean => {
      const owner = ownerByKey.get(key)
      if (owner !== undefined && owner !== path) {
        return false
      }
      ownerByKey.set(key, path)
      return true
    }
  const projections = new Map<string, ClaudeUsagePersistedFile>()
  const dirtyPaths = new Set<string>()
  const dirtyFullReadOwners = new Set<string>()
  for (const path of files) {
    const plan = plans.get(path)!
    if (plan.previous) {
      const claim = claimFor(path)
      for (const key of plan.previous.ownedDedupeKeys) {
        claim(key)
      }
      projections.set(path, plan.previous)
      if (plan.mode !== 'rebuild' && plan.previous.deferredReconcilePending) {
        dirtyPaths.add(path)
        if (plan.previous.ownedDedupeKeys.length > 0) {
          dirtyFullReadOwners.add(path)
        }
      }
    }
  }
  let lateOwnerLoss = lostOwner
  const publishRead = async (
    path: string,
    read: ClaudeUsageScanFile | 'removed',
    previous?: ClaudeUsagePersistedFile
  ): Promise<void> => {
    const releasedKeys: string[] = []
    if (read === 'removed' || !read.resumed) {
      for (const key of previous?.ownedDedupeKeys ?? []) {
        if (ownerByKey.get(key) === path) {
          ownerByKey.delete(key)
          releasedKeys.push(key)
        }
      }
    }
    if (read === 'removed') {
      lateOwnerLoss ||= releasedKeys.length > 0
      projections.delete(path)
      return
    }
    const projected = await projectClaudeUsageScanFile(
      read,
      worktreeLookup,
      claimFor(path),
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
  const changed = files.filter((path) => plans.get(path)?.mode !== 'reuse')
  const readBudget = new UsageScanReadBudget()
  const checkpointDue = createUsageScanCheckpointClock()
  for (let index = 0; index < changed.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = changed.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const reads = await Promise.all(
      batch.map(async (path) => {
        const plan = plans.get(path)!
        try {
          return await readClaudeUsageScanFile(path, plan.resume, plan.reproject)
        } catch (error) {
          if (plan.mode !== 'upgrade' || !plan.previous) {
            throw error
          }
          // The optional read can race log rotation. A surviving copy must reclaim a missing owner.
          const current = await getClaudeUsageProcessedFileStat(path).catch((reason: unknown) => {
            if (isDefinitiveAbsence(reason)) {
              return null
            }
            throw reason
          })
          if (current && !sameClaudeSource(plan.previous, current)) {
            throw error
          }
          return current ? null : ('removed' as const)
        }
      })
    )
    for (const [offset, path] of batch.entries()) {
      const read = reads[offset]
      if (read) {
        await publishRead(path, read, plans.get(path)?.previous)
      }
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
          const entry = projections.get(path)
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
      await publishRead(path, await readClaudeUsageScanFile(path), previous)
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
        claimFor(ownerPath),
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
  for (const path of files) {
    const processed = projections.get(path)
    if (processed) {
      processedFiles.push(processed)
      mergeClaudeSessions(sessionsById, projectedClaudeSessions(processed))
      mergeClaudeDailyAggregates(dailyByKey, processed.dailyAggregates)
    }
  }
  return {
    processedFiles,
    sessions: finalizeClaudeSessions(sessionsById),
    dailyAggregates: [...dailyByKey.values()].sort((a, b) =>
      a.day === b.day ? a.projectLabel.localeCompare(b.projectLabel) : a.day.localeCompare(b.day)
    )
  }
}
